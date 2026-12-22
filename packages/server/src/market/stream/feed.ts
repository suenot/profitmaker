import { ContractError, toContractError } from '../errors';
import type { Session, StreamLink } from './link';
import { channelSubject, decode, replaySubject, Sequencer, snapshotSubject, type Channel, type WireKind, type WireMessage } from './wire';

export type FeedEvent =
  /** Subscribed, and the edge answered with its order book: at the start, after a reconnect (`again`) and after resync(). */
  | { type: 'synced'; book: WireMessage<'book'>; again: boolean }
  /** Messages of a trade or status channel were lost on the way. */
  | { type: 'missed' }
  | { type: 'message'; message: WireMessage };

/** Where a feed puts what it hears. */
export interface FeedSink {
  push(event: FeedEvent): void;
  fail(error: unknown): void;
}

export interface FeedTiming {
  /** How long the edge may take to answer with its book before the attempt fails. */
  syncMs: number;
  /** One request for the book. */
  requestMs: number;
  /** Pause between requests and between attempts to connect again. */
  pauseMs: number;
  /** How long a feed that worked may be away before it gives up (the hub then takes another provider). */
  graceMs: number;
  /** Silence after which the edge is asked whether it is still there. */
  idleMs: number;
}

export const FEED_TIMING: FeedTiming = { syncMs: 7_000, requestMs: 3_000, pauseMs: 1_000, graceMs: 10_000, idleMs: 20_000 };
const MAX_MISSED_PROBES = 3;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One instrument's messages, kept flowing across reconnects. An unknown or
 * dead market is silent on NATS, so a feed counts as working only after the
 * edge answered with its book, and asks again when the channel goes quiet.
 */
export class Feed {
  private session: Session | null = null;
  private readonly order = new Map<WireKind, Sequencer>();
  private syncing = false;
  private synced = false;
  private downSince: number | null = null;
  private heardAt = 0;
  private giveUp: ((error: unknown) => void) | null = null;

  constructor(
    private readonly link: StreamLink,
    private readonly channel: Channel,
    private readonly kinds: readonly WireKind[],
    private readonly sink: FeedSink,
    private readonly timing: FeedTiming,
  ) {}

  /** Run until the signal aborts; a feed that cannot go on fails the sink. */
  start(signal: AbortSignal): void {
    this.run(signal).catch((error: unknown) => this.sink.fail(error));
  }

  /** Ask for the book again (an order book lost its place). */
  resync(): void {
    const session = this.session;
    if (session && !this.syncing) this.sync(session).catch((error: unknown) => this.giveUp?.(error));
  }

  /**
   * Ask for the trades since a moment again. Best effort: the broker keeps a
   * few minutes and may refuse, and the live trades go on either way.
   */
  replay(sinceUs: number): void {
    const push = (data: Uint8Array) => {
      const message = decode(data, this.channel, 'trade');
      if (message) this.sink.push({ type: 'message', message });
    };
    this.session?.replay(replaySubject(this.channel), sinceUs, push).catch(() => undefined);
  }

  private async run(signal: AbortSignal): Promise<void> {
    const letGo = this.link.hold();
    try {
      while (!signal.aborted) {
        try {
          const session = await this.link.open();
          if (!signal.aborted) await this.follow(session, signal);
        } catch (error) {
          if (signal.aborted) return;
          const failure = toContractError(error);
          if (!this.synced || failure.body.code === 'NOT_SUPPORTED') throw failure;
          this.downSince ??= Date.now();
          if (Date.now() - this.downSince >= this.timing.graceMs) throw failure;
          await wait(this.timing.pauseMs);
        }
      }
    } finally {
      letGo();
    }
  }

  /** Listen on one connection; resolves on abort, rejects when the feed breaks. */
  private follow(session: Session, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const stops: Array<() => void> = [];
      let over = false;
      const finish = (settle: () => void) => {
        if (over) return;
        over = true;
        clearInterval(watch);
        signal.removeEventListener('abort', onAbort);
        for (const stop of stops) stop();
        this.session = null;
        this.syncing = false;
        this.giveUp = null;
        settle();
      };
      const onAbort = () => finish(resolve);
      const fail = (error: unknown) => finish(() => reject(error));
      const watch = this.watch(session, fail);
      signal.addEventListener('abort', onAbort, { once: true });
      this.session = session;
      this.giveUp = fail;
      for (const kind of this.kinds) {
        const stop = session.listen(channelSubject(this.channel, kind), { message: (data) => this.receive(kind, data), end: fail });
        if (over) return stop();
        stops.push(stop);
      }
      this.syncing = true;
      session
        .settled()
        .then(() => this.sync(session))
        .catch(fail);
    });
  }

  private receive(kind: WireKind, data: Uint8Array): void {
    const message = decode(data, this.channel, kind);
    if (!message) return;
    this.heardAt = Date.now();
    // A book keeps its own place: only a snapshot helps it over a gap.
    if (kind !== 'book') {
      let order = this.order.get(kind);
      if (!order) this.order.set(kind, (order = new Sequencer()));
      const place = order.accept(message.epoch, message.seq);
      if (place === 'seen') return;
      if (place === 'gap') this.sink.push({ type: 'missed' });
    }
    this.sink.push({ type: 'message', message });
  }

  private async sync(session: Session): Promise<void> {
    this.syncing = true;
    const deadline = Date.now() + this.timing.syncMs;
    for (;;) {
      try {
        const book = await this.requestBook(session);
        if (this.session !== session) return;
        const again = this.synced;
        this.syncing = false;
        this.synced = true;
        this.downSince = null;
        this.sink.push({ type: 'synced', book, again });
        return;
      } catch (error) {
        const code = toContractError(error).body.code;
        if (session.ended || code === 'NOT_SUPPORTED' || Date.now() + this.timing.pauseMs >= deadline) throw error;
      }
      await wait(this.timing.pauseMs);
      if (this.session !== session) return;
    }
  }

  private async requestBook(session: Session): Promise<WireMessage<'book'>> {
    const book = decode(await session.request(snapshotSubject(this.channel), this.timing.requestMs), this.channel, 'book');
    if (!book || book.data.update !== 'snapshot') throw ContractError.of('UPSTREAM_UNAVAILABLE', 'the stream answered outside its wire format v1');
    this.heardAt = Date.now();
    return book;
  }

  /** A quiet market and a dead edge look the same, so ask after a silence. */
  private watch(session: Session, fail: (error: unknown) => void): ReturnType<typeof setInterval> {
    let probing = false;
    let missed = 0;
    this.heardAt = Date.now();
    return setInterval(() => {
      if (probing || this.syncing) return;
      if (Date.now() - this.heardAt < this.timing.idleMs) {
        missed = 0;
        return;
      }
      probing = true;
      this.requestBook(session)
        .then(
          () => {
            missed = 0;
          },
          (error: unknown) => {
            missed += 1;
            if (missed >= MAX_MISSED_PROBES) fail(error);
          },
        )
        .finally(() => {
          probing = false;
        });
    }, this.timing.idleMs / 4);
  }
}
