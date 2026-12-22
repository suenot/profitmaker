import {
  asTsUs,
  topicOf,
  type ErrorBody,
  type Footprint,
  type FootprintTimeframe,
  type StreamChannel,
  type StreamServerMessage,
  type Trade,
  type Trades,
  type Transport,
  type TsPrecision,
} from '@profitmaker/types/contract';
import { ContractError } from './errors';
import { FootprintTape, type FootprintMarks } from './footprintTape';

/** Changes are collected this long before they go out: a busy market prints hundreds of trades a second. */
export const FLUSH_MS = 250;
/** A tape nobody reads goes on this long, so a reload of the page finds its bars. */
export const GRACE_MS = 5 * 60_000;
/** Tapes at once; past it the one unread for longest makes room. */
export const MAX_TAPES = 50;
/** How long a read over HTTP waits for the first trades. */
export const FIRST_TRADES_MS = 10_000;

export type StatusMessage = Extract<StreamServerMessage, { op: 'status' }>;

/** What one footprint topic is told. */
export interface FootprintListener {
  /** The trades are there; comes once, before any update. */
  source(provider: string, transport: Transport): void;
  update(data: Footprint, snapshot: boolean): void;
  status(message: StatusMessage): void;
  /** The trades stopped for good; nothing follows. */
  failed(error: ErrorBody): void;
}

export interface FootprintFollower {
  /** Everything so far, null before the first trade. */
  snapshot(): Footprint | null;
  close(): void;
}

export interface FootprintsOptions {
  /** Follow a trades channel (StreamHub.watch). */
  watch: (channel: StreamChannel, onMessage: (m: StreamServerMessage) => void) => () => void;
  /** The recent trades over a plain read, and how their provider streams trades. */
  recentTrades: (channel: StreamChannel) => Promise<{ value: Trades; provider: string; transport: Transport }>;
  flushMs?: number;
  graceMs?: number;
  maxTapes?: number;
  firstTradesMs?: number;
}

export type FootprintChannel = Omit<StreamChannel, 'type' | 'timeframe'> & { timeframe: FootprintTimeframe };

interface Follower {
  timeframe: FootprintTimeframe;
  listener: FootprintListener;
  marks: FootprintMarks;
  /** The next message has to carry everything. */
  replace: boolean;
}

interface Feed {
  key: string;
  channel: StreamChannel;
  tape: FootprintTape;
  precision: TsPrecision;
  provider: string | null;
  transport: Transport | null;
  /** Set while the trades are down. */
  down: StatusMessage | null;
  /**
   * What a read of the recent trades may add: the time after the last trade
   * taken before the live ones came (back), up to the first live one. Time
   * and not trade ids, because an exchange may number the trades it streams
   * and the trades it lists differently.
   */
  from: number;
  until: number;
  reading: boolean;
  /** Asked to read again while reading. */
  again: boolean;
  followers: Set<Follower>;
  flush: ReturnType<typeof setTimeout> | null;
  idle: ReturnType<typeof setTimeout> | null;
  idleSince: number;
  closed: boolean;
  failure: ErrorBody | null;
  /** There is something to answer with, or never will be. */
  settled: Promise<void>;
  settle: () => void;
  stop: () => void;
}

/**
 * Footprints of the instruments somebody looks at. One tape per trades
 * channel serves every timeframe and every reader of it: it starts with the
 * recent trades the exchange still lists, follows the live ones, and lives on
 * for a while after the last reader. So the longer it is watched the further
 * back its bars reach, across reloads of the page.
 */
export class Footprints {
  private readonly feeds = new Map<string, Feed>();
  private idleSeq = 0;

  constructor(private readonly options: FootprintsOptions) {}

  /** Throws a ContractError when the trades are refused at once. */
  follow(channel: FootprintChannel, listener: FootprintListener): FootprintFollower {
    const feed = this.feedOf(channel);
    const follower: Follower = { timeframe: channel.timeframe, listener, marks: new Map(), replace: false };
    feed.followers.add(follower);
    this.wake(feed);
    if (feed.provider !== null && feed.transport !== null) {
      listener.source(feed.provider, feed.transport);
      if (!feed.tape.empty) listener.update(this.footprint(feed, channel.timeframe), true);
      if (feed.down) listener.status(feed.down);
    }
    return {
      snapshot: () => (feed.tape.empty ? null : this.footprint(feed, channel.timeframe)),
      close: () => {
        if (!feed.followers.delete(follower)) return;
        if (feed.followers.size === 0) this.rest(feed);
      },
    };
  }

  /** One answer; asking again within the grace period finds the tape still running. */
  async read(channel: FootprintChannel, limit?: number): Promise<{ value: Footprint; provider: string }> {
    const feed = this.feedOf(channel);
    if (feed.followers.size === 0) this.rest(feed);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([feed.settled, new Promise<void>((resolve) => (timer = setTimeout(resolve, this.options.firstTradesMs ?? FIRST_TRADES_MS)))]);
    clearTimeout(timer);
    if (feed.failure) throw new ContractError(feed.failure);
    if (feed.provider === null) {
      throw feed.down?.error
        ? new ContractError(feed.down.error)
        : ContractError.of('UPSTREAM_UNAVAILABLE', `no trades of ${channel.symbol} from ${channel.exchange} yet; try again`);
    }
    return { value: this.footprint(feed, channel.timeframe, limit), provider: feed.provider };
  }

  close(): void {
    for (const feed of this.feeds.values()) this.drop(feed);
  }

  private feedOf({ exchange, market, symbol, provider }: FootprintChannel): Feed {
    const channel: StreamChannel = { exchange, market, symbol, type: 'trades', ...(provider ? { provider } : {}) };
    const key = topicOf(channel);
    const running = this.feeds.get(key);
    if (running) return running;
    this.makeRoom();

    let settle!: () => void;
    const settled = new Promise<void>((resolve) => (settle = resolve));
    const feed: Feed = {
      key,
      channel,
      tape: new FootprintTape(),
      precision: 'ms',
      provider: null,
      transport: null,
      down: null,
      from: -Infinity,
      until: Infinity,
      reading: false,
      again: false,
      followers: new Set(),
      flush: null,
      idle: null,
      idleSince: 0,
      closed: false,
      failure: null,
      settled,
      settle,
      stop: () => undefined,
    };
    this.feeds.set(key, feed);
    // The first messages may come before watch returns.
    const stop = this.options.watch(channel, (m) => this.onMessage(feed, m));
    if (feed.failure) throw new ContractError(feed.failure);
    feed.stop = stop;
    // A quiet market may not trade for minutes: what it lists comes first.
    if (!feed.reading) void this.readRecent(feed);
    return feed;
  }

  private onMessage(feed: Feed, m: StreamServerMessage): void {
    if (feed.closed) return;
    switch (m.op) {
      case 'subscribed': {
        const before = feed.provider;
        this.serve(feed, m.provider, m.transport);
        if (before !== null && before !== m.provider) {
          for (const f of feed.followers) f.listener.status({ op: 'status', topic: feed.key, state: 'live', provider: m.provider });
        }
        void this.readRecent(feed);
        return;
      }
      case 'trades': {
        feed.precision = m.data.ts_precision;
        const fresh = m.data.trades.filter((t) => t.ts_us > feed.from);
        if (feed.until === Infinity) for (const t of fresh) feed.until = Math.min(feed.until, t.ts_us);
        this.add(feed, fresh);
        return;
      }
      case 'status':
        if (m.state === 'live') {
          feed.down = null;
          feed.provider = m.provider ?? feed.provider;
          // What was missed meanwhile, as far as the exchange still lists it.
          feed.from = feed.tape.lastTsUs ?? feed.from;
          feed.until = Infinity;
          void this.readRecent(feed);
        } else feed.down = m;
        for (const f of feed.followers) f.listener.status(m);
        return;
      case 'error': {
        if (!m.fatal) return;
        feed.failure = m.error;
        const followers = [...feed.followers];
        this.drop(feed);
        for (const f of followers) f.listener.failed(m.error);
        return;
      }
      default:
        return;
    }
  }

  private serve(feed: Feed, provider: string, transport: Transport): void {
    const first = feed.provider === null;
    feed.provider = provider;
    feed.transport = transport;
    if (first) for (const f of feed.followers) f.listener.source(provider, transport);
  }

  private async readRecent(feed: Feed): Promise<void> {
    feed.again = true;
    if (feed.reading) return;
    feed.reading = true;
    while (feed.again && !feed.closed) {
      feed.again = false;
      try {
        const { value, provider, transport } = await this.options.recentTrades(
          feed.provider === null ? feed.channel : { ...feed.channel, provider: feed.provider },
        );
        if (feed.closed) return;
        if (feed.provider === null) this.serve(feed, provider, transport);
        const missed = value.trades.filter((t) => t.ts_us > feed.from && t.ts_us < feed.until);
        feed.precision = value.ts_precision;
        for (const t of missed) feed.from = Math.max(feed.from, t.ts_us);
        this.add(feed, missed, true);
      } catch {
        // The live trades go on without the earlier ones.
      }
      if (feed.provider !== null) feed.settle();
    }
    feed.reading = false;
  }

  private add(feed: Feed, trades: readonly Trade[], replace = false): void {
    const { added, regridded } = feed.tape.add(trades);
    if (added.length === 0) return;
    for (const f of feed.followers) {
      if (replace || regridded) f.replace = true;
      if (!f.replace) feed.tape.mark(f.timeframe, f.marks, added);
    }
    if (feed.followers.size > 0) feed.flush ??= setTimeout(() => this.flush(feed), replace ? 0 : (this.options.flushMs ?? FLUSH_MS));
  }

  private flush(feed: Feed): void {
    feed.flush = null;
    for (const f of feed.followers) {
      if (!f.replace && f.marks.size === 0) continue;
      const data = this.footprint(feed, f.timeframe);
      if (!f.replace) data.bars = feed.tape.changes(f.timeframe, f.marks);
      const snapshot = f.replace;
      f.replace = false;
      f.marks.clear();
      f.listener.update(data, snapshot);
    }
  }

  private footprint(feed: Feed, timeframe: FootprintTimeframe, limit?: number): Footprint {
    const { exchange, market, symbol } = feed.channel;
    const since = feed.tape.sinceUs(timeframe);
    return {
      exchange,
      market,
      symbol,
      timeframe,
      ts_precision: feed.precision,
      price_step: feed.tape.priceStep(timeframe),
      since_us: since === null ? null : asTsUs(since),
      bars: feed.tape.bars(timeframe, limit),
    };
  }

  private wake(feed: Feed): void {
    if (feed.idle) clearTimeout(feed.idle);
    feed.idle = null;
  }

  /** Nobody reads the tape now: it goes on for the grace period, counted from here. */
  private rest(feed: Feed): void {
    if (feed.closed) return;
    this.wake(feed);
    feed.idleSince = ++this.idleSeq;
    feed.idle = setTimeout(() => this.drop(feed), this.options.graceMs ?? GRACE_MS);
    (feed.idle as { unref?: () => void }).unref?.();
  }

  private drop(feed: Feed): void {
    if (feed.closed) return;
    feed.closed = true;
    this.wake(feed);
    if (feed.flush) clearTimeout(feed.flush);
    feed.followers.clear();
    this.feeds.delete(feed.key);
    feed.settle();
    feed.stop();
  }

  private makeRoom(): void {
    if (this.feeds.size < (this.options.maxTapes ?? MAX_TAPES)) return;
    let idle: Feed | null = null;
    for (const f of this.feeds.values()) if (f.idle && (idle === null || f.idleSince < idle.idleSince)) idle = f;
    if (!idle) throw ContractError.of('RATE_LIMITED', 'this server follows as many footprints as it can; close one and try again');
    this.drop(idle);
  }
}
