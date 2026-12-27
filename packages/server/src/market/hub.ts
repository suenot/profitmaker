import {
  topicOf,
  type Candle,
  type ErrorBody,
  type StreamChannel,
  type StreamServerMessage,
  type StreamType,
  type Ticker,
  type Timeframe,
  type Transport,
} from '@profitmaker/types/contract';
import { BookState } from './book';
import { allowsFailover, ContractError, countsAgainstHealth, toContractError } from './errors';
import { Footprints, type FootprintChannel, type FootprintFollower, type FootprintsOptions } from './footprints';
import type { MarketProvider, StreamRequest, StreamUpdate } from './provider';
import type { MarketRegistry, ResolveRequest } from './registry';

/** How often a provider that does not push is asked again. */
export const PULL_INTERVAL_MS: Readonly<Record<StreamType, number>> = Object.freeze({
  trades: 1_000,
  candles: 5_000,
  orderbook: 500,
  ticker: 5_000,
});
export const RETRY_BASE_MS = 1_000;
export const RETRY_MAX_MS = 60_000;
/** How often a topic on a stand-in provider looks whether a better one is back. */
export const RETURN_MS = 60_000;
export const MAX_TOPICS_PER_CLIENT = 50;
/** Trade ids remembered per topic to drop repeats (pull windows overlap). */
const SEEN_TRADES = 5_000;
/** Candles remembered per topic to send only changed ones. */
const KEPT_CANDLES = 10;
/** Candles asked for per poll: the open one and the one before it. */
const POLLED_CANDLES = 2;
/** Trades a footprint asks for to begin with: the most one read returns. */
const RECENT_TRADES = 1_000;

/** One connected client, as the hub needs it. */
export interface HubClient {
  readonly id: string;
  /** Auth-service identity for metering paid streams; null or absent when signed out. */
  readonly billingUserId?: string | null;
  /** A subscriber inside the server: nobody pays for what the server reads for itself. */
  readonly internal?: boolean;
  send(message: StreamServerMessage): void;
  /** Receive what is published on the topic (Bun: ws.subscribe). */
  join(topic: string): void;
  leave(topic: string): void;
}

/** Usage metering of one subscriber of one topic (see services/usageMeter). */
export interface UsageHandle {
  publication(bytes?: number): void;
  pause(): void;
  resume(): void;
  close(): void;
}

export interface HubOptions {
  registry: MarketRegistry;
  /** Send a serialized message to every client joined to the topic. */
  publish: (topic: string, text: string) => void;
  /**
   * Start metering a subscription. Throw a ContractError to refuse it (a paid
   * stream without a billing identity). Omitted: no metering.
   */
  usage?: (client: HubClient, channel: StreamChannel) => UsageHandle | undefined;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  intervals?: Partial<Record<StreamType, number>>;
  maxTopicsPerClient?: number;
  footprints?: Pick<FootprintsOptions, 'flushMs' | 'graceMs' | 'maxTapes' | 'firstTradesMs'>;
}

interface Subscriber {
  client: HubClient;
  usage?: UsageHandle;
}

interface Topic {
  key: string;
  channel: StreamChannel;
  /** What is asked of a provider: the trades for a footprint. */
  req: StreamRequest;
  subscribers: Map<string, Subscriber>;
  /** Subscribers still waiting for their `subscribed` answer, with their request ids. */
  waiting: Map<string, string>;
  abort: AbortController;
  provider: string | null;
  transport: Transport | null;
  retrying: boolean;
  attempt: number;
  book: BookState | null;
  bookStale: boolean;
  ticker: Ticker | null;
  candles: Map<number, Candle>;
  seenTrades: Set<string>;
  /** A footprint topic's place at the tape, and the number of its last message. */
  footprint: FootprintFollower | null;
  footprintSeq: number;
  /** Providers that do not carry this instrument: no use returning to them. */
  refused: Set<string>;
}

/** One provider's updates for a topic, opened and stopped on its own. */
interface Source {
  provider: MarketProvider;
  /** Taken from `updates` already, to see that the source works. */
  first?: Delivery;
  updates: AsyncGenerator<Delivery>;
  stop(): void;
}

interface Delivery {
  transport: Transport;
  update: StreamUpdate;
}

/** The type a provider streams for a channel: a footprint is made of trades. */
const sourceType = (channel: StreamChannel): StreamType => (channel.type === 'footprint' ? 'trades' : channel.type);

const resolveRequest = (channel: StreamChannel): ResolveRequest => ({
  exchange: channel.exchange,
  market: channel.market,
  dataType: sourceType(channel),
  provider: channel.provider,
  mode: 'stream',
});

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

const sameCandle = (a: Candle, b: Candle) =>
  a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

/**
 * Fan-out of market streams to WebSocket clients. One upstream source per
 * topic, however many clients read it; the source stops when the last one
 * leaves. Push providers stream, pull providers are polled. A failing source
 * fails over to the next provider the registry offers, then retries with a
 * growing pause; a topic on a stand-in returns to the better provider once
 * that one works again. Order books go out as a snapshot and numbered deltas. A
 * footprint has no source of its own: it is added up from the trades topic of
 * its instrument (see Footprints).
 */
export class StreamHub {
  private topics = new Map<string, Topic>();
  /** Subscribers inside the server, per topic (see watch). */
  private taps = new Map<string, Map<string, (m: StreamServerMessage) => void>>();
  private internalSeq = 0;
  private clientTopics = new Map<string, Set<string>>();
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly intervals: Record<StreamType, number>;
  private readonly maxTopics: number;
  readonly footprints: Footprints;

  constructor(private readonly options: HubOptions) {
    this.sleep = options.sleep ?? abortableSleep;
    this.intervals = { ...PULL_INTERVAL_MS, ...options.intervals };
    this.maxTopics = options.maxTopicsPerClient ?? MAX_TOPICS_PER_CLIENT;
    this.footprints = new Footprints({
      ...options.footprints,
      watch: (channel, onMessage) => this.watch(channel, onMessage),
      recentTrades: async (channel) => {
        let transport: Transport = 'pull';
        const answer = await options.registry.call({ ...channel, dataType: 'trades' }, (p) => {
          transport = p.capabilities().data.trades?.stream ?? 'pull';
          return p.trades({ ...channel, limit: RECENT_TRADES });
        });
        return { ...answer, transport };
      },
    });
  }

  stats(): { topics: number; clients: number } {
    return { topics: this.topics.size, clients: this.clientTopics.size };
  }

  subscribe(client: HubClient, id: string, channel: StreamChannel): void {
    const key = topicOf(channel);
    const mine = this.clientTopics.get(client.id) ?? new Set<string>();
    const refuse = (error: ErrorBody) => client.send({ op: 'error', id, topic: key, error, fatal: true });

    if (mine.has(key)) return refuse(ContractError.of('CONFLICT', 'already subscribed to this topic').body);
    if (mine.size >= this.maxTopics) {
      return refuse(ContractError.of('RATE_LIMITED', `subscription limit reached (max ${this.maxTopics} per connection)`).body);
    }
    const req: StreamRequest = {
      exchange: channel.exchange,
      market: channel.market,
      symbol: channel.symbol,
      type: sourceType(channel),
      ...(channel.type === 'candles' && channel.timeframe ? { timeframe: channel.timeframe as Timeframe } : {}),
    };
    try {
      const found = this.options.registry.candidates(resolveRequest(channel));
      if (found.length === 0) throw ContractError.of('NO_PROVIDER', `no provider streams ${req.type} for ${req.exchange} ${req.market}`);
    } catch (error) {
      return refuse(toContractError(error).body);
    }
    let usage: UsageHandle | undefined;
    try {
      usage = client.internal ? undefined : this.options.usage?.(client, channel);
    } catch (error) {
      return refuse(toContractError(error).body);
    }
    usage?.pause();

    let topic = this.topics.get(key);
    const created = !topic;
    if (!topic) {
      topic = {
        key,
        channel,
        req,
        subscribers: new Map(),
        waiting: new Map(),
        abort: new AbortController(),
        provider: null,
        transport: null,
        retrying: false,
        attempt: 0,
        book: null,
        bookStale: true,
        ticker: null,
        candles: new Map(),
        seenTrades: new Set(),
        footprint: null,
        footprintSeq: 0,
        refused: new Set(),
      };
      this.topics.set(key, topic);
    }
    topic.subscribers.set(client.id, { client, usage });
    mine.add(key);
    this.clientTopics.set(client.id, mine);
    client.join(key);

    if (topic.provider === null) topic.waiting.set(client.id, id);
    else {
      this.sendSubscribed(topic, client, id);
      this.sendLatest(topic, client);
    }
    if (!created) return;
    if (channel.type === 'footprint') this.follow(topic);
    else void this.run(topic);
  }

  unsubscribe(client: HubClient, key: string): void {
    const topic = this.topics.get(key);
    if (!topic || !topic.subscribers.has(client.id)) {
      client.send({ op: 'error', topic: key, error: ContractError.of('NOT_FOUND', 'not subscribed to this topic').body, fatal: false });
      return;
    }
    this.remove(topic, client.id);
    client.send({ op: 'unsubscribed', topic: key });
  }

  /**
   * A subscriber inside the server (the conditional-order engine, a
   * footprint): it gets the topic's messages as objects and shares the
   * upstream source with the WebSocket clients of the same topic. It is not
   * metered. The returned function leaves.
   */
  watch(channel: StreamChannel, onMessage: (m: StreamServerMessage) => void): () => void {
    const id = `internal:${++this.internalSeq}`;
    const client: HubClient = {
      id,
      internal: true,
      send: onMessage,
      join: (key) => {
        let m = this.taps.get(key);
        if (!m) this.taps.set(key, (m = new Map()));
        m.set(id, onMessage);
      },
      leave: (key) => {
        const m = this.taps.get(key);
        m?.delete(id);
        if (m && m.size === 0) this.taps.delete(key);
      },
    };
    this.subscribe(client, id, channel);
    return () => this.unsubscribe(client, topicOf(channel));
  }

  /** A fresh order book or footprint for a client that saw a seq gap. */
  resync(client: HubClient, key: string): void {
    const topic = this.topics.get(key);
    const mine = topic?.subscribers.has(client.id) ? topic : undefined;
    const book = mine?.book?.snapshot();
    const footprint = mine?.footprint?.snapshot();
    if (mine?.book && book) client.send({ op: 'book_snapshot', topic: key, seq: mine.book.seq, data: book });
    else if (mine && footprint) client.send({ op: 'footprint', topic: key, seq: mine.footprintSeq, snapshot: true, data: footprint });
    else {
      client.send({
        op: 'error',
        topic: key,
        error: ContractError.of('BAD_REQUEST', 'no order book or footprint on this topic yet').body,
        fatal: false,
      });
    }
  }

  /** The client disconnected: leave every topic without answering. */
  drop(client: HubClient): void {
    for (const key of this.clientTopics.get(client.id) ?? []) {
      const topic = this.topics.get(key);
      if (topic) this.remove(topic, client.id, false);
    }
    this.clientTopics.delete(client.id);
  }

  /** Stop every source (server shutdown, tests). */
  close(): void {
    for (const topic of this.topics.values()) topic.abort.abort();
    this.footprints.close();
    this.topics.clear();
    this.clientTopics.clear();
  }

  private remove(topic: Topic, clientId: string, leave = true): void {
    const sub = topic.subscribers.get(clientId);
    if (!sub) return;
    topic.subscribers.delete(clientId);
    topic.waiting.delete(clientId);
    sub.usage?.close();
    if (leave) sub.client.leave(topic.key);
    const mine = this.clientTopics.get(clientId);
    mine?.delete(topic.key);
    if (mine && mine.size === 0) this.clientTopics.delete(clientId);
    if (topic.subscribers.size === 0) {
      topic.abort.abort();
      this.topics.delete(topic.key);
    }
  }

  private publish(topic: Topic, message: StreamServerMessage): void {
    const text = JSON.stringify(message);
    this.options.publish(topic.key, text);
    for (const tap of this.taps.get(topic.key)?.values() ?? []) {
      try {
        tap(message);
      } catch {
        // A server-side subscriber's failure must not stop the topic.
      }
    }
    for (const sub of topic.subscribers.values()) {
      if (!sub.usage) continue;
      sub.usage.resume();
      sub.usage.publication(text.length);
    }
  }

  private answerWaiting(topic: Topic): void {
    for (const [clientId, id] of topic.waiting) {
      const sub = topic.subscribers.get(clientId);
      if (sub) this.sendSubscribed(topic, sub.client, id);
    }
    topic.waiting.clear();
  }

  private sendSubscribed(topic: Topic, client: HubClient, id: string): void {
    client.send({
      op: 'subscribed',
      id,
      topic: topic.key,
      provider: topic.provider!,
      transport: topic.transport!,
      interval_ms: topic.transport === 'pull' ? this.intervals[topic.req.type] : null,
    });
  }

  /** What a client joining a live topic needs at once. Trades start with the next print. */
  private sendLatest(topic: Topic, client: HubClient): void {
    const footprint = topic.footprint?.snapshot();
    if (footprint) {
      client.send({ op: 'footprint', topic: topic.key, seq: topic.footprintSeq, snapshot: true, data: footprint });
      return;
    }
    const book = topic.book?.snapshot();
    if (topic.req.type === 'orderbook' && topic.book && book && !topic.bookStale) {
      client.send({ op: 'book_snapshot', topic: topic.key, seq: topic.book.seq, data: book });
    } else if (topic.req.type === 'ticker' && topic.ticker) {
      client.send({ op: 'ticker', topic: topic.key, data: topic.ticker });
    } else if (topic.req.type === 'candles' && topic.candles.size > 0) {
      const { exchange, market, symbol, timeframe } = topic.req;
      const candles = [...topic.candles.values()].sort((a, b) => a.ts_us - b.ts_us);
      client.send({
        op: 'candles',
        topic: topic.key,
        data: { exchange, market, symbol, timeframe: timeframe!, ts_precision: 'ms', candles },
      });
    }
  }

  private fatal(topic: Topic, error: ContractError): void {
    if (topic.abort.signal.aborted) return;
    const message = { op: 'error', topic: topic.key, error: error.body, fatal: true } as const;
    // Who still waits for the answer to a subscribe knows its request, not the topic yet.
    for (const [id, request] of Array.from(topic.waiting)) {
      topic.subscribers.get(id)?.client.send({ ...message, id: request });
      this.remove(topic, id);
    }
    if (topic.subscribers.size > 0) this.publish(topic, message);
    // A copy: remove() deletes from the map being walked.
    for (const id of Array.from(topic.subscribers.keys())) this.remove(topic, id);
  }

  /** Feed a footprint topic from the tape of its instrument, with the state of the trades behind it. */
  private follow(topic: Topic): void {
    try {
      topic.footprint = this.footprints.follow(topic.channel as FootprintChannel, {
        source: (provider, transport) => {
          topic.provider = provider;
          topic.transport = transport;
          this.answerWaiting(topic);
        },
        update: (data, snapshot) => {
          topic.footprintSeq += 1;
          this.publish(topic, { op: 'footprint', topic: topic.key, seq: topic.footprintSeq, snapshot, data });
        },
        status: (message) => {
          if (message.provider !== null) topic.provider = message.provider;
          if (message.state === 'retrying') for (const sub of topic.subscribers.values()) sub.usage?.pause();
          this.publish(topic, { ...message, topic: topic.key });
        },
        failed: (error) => this.fatal(topic, new ContractError(error)),
      });
    } catch (error) {
      return this.fatal(topic, toContractError(error));
    }
    const leave = () => topic.footprint?.close();
    if (topic.abort.signal.aborted) leave();
    else topic.abort.signal.addEventListener('abort', leave, { once: true });
  }

  private async run(topic: Topic): Promise<void> {
    const signal = topic.abort.signal;
    const { registry } = this.options;
    const req = topic.req;
    let back: Source | null = null;
    scan: while (!signal.aborted) {
      if (back?.provider.removed?.aborted) {
        back.stop();
        back = null;
      }
      let candidates: MarketProvider[];
      try {
        candidates = registry.candidates(resolveRequest(topic.channel)).filter((p) => !p.removed?.aborted);
      } catch (error) {
        back?.stop();
        return this.fatal(topic, toContractError(error));
      }
      if (candidates.length === 0) {
        back?.stop();
        return this.fatal(topic, ContractError.of('NO_PROVIDER', `no provider streams ${req.type} for ${req.exchange} ${req.market}`));
      }
      // The one that is back runs already; the others stay behind it.
      const returned: MarketProvider | undefined = back?.provider;
      if (returned) candidates = [returned, ...candidates.filter((p) => p.id !== returned.id)];
      let last: ContractError | null = null;
      for (const provider of candidates) {
        if (signal.aborted) return;
        if (provider.removed?.aborted) {
          if (back?.provider === provider) {
            back.stop();
            back = null;
          }
          continue scan;
        }
        const source: Source = back ?? this.open(provider, req, signal);
        back = null;
        try {
          back = await this.serve(topic, source, signal);
          if (signal.aborted) return back?.stop();
          if (provider.removed?.aborted) {
            back?.stop();
            back = null;
            // The registration is gone: choose again from who serves the exchange now.
            continue scan;
          }
          if (back) break;
          throw ContractError.of('UPSTREAM_UNAVAILABLE', 'the stream ended');
        } catch (error) {
          if (signal.aborted) return;
          if (provider.removed?.aborted) {
            back?.stop();
            back = null;
            continue scan;
          }
          last = this.failed(topic, provider, error);
          if (!allowsFailover(last.body.code)) return this.fatal(topic, last);
        }
      }
      if (back) continue;
      // Every candidate failed. A symbol nobody lists or a type nobody streams will not heal.
      if (last && !countsAgainstHealth(last.body.code)) return this.fatal(topic, last);
      const usual = Math.min(RETRY_BASE_MS * 2 ** topic.attempt, RETRY_MAX_MS);
      // An exchange that says when to come back is not asked before.
      const delay = Math.max(usual, last?.body.retry_after_ms ?? 0);
      topic.attempt += 1;
      topic.retrying = true;
      for (const sub of topic.subscribers.values()) sub.usage?.pause();
      this.publish(topic, {
        op: 'status',
        topic: topic.key,
        state: 'retrying',
        provider: null,
        retry_in_ms: delay,
        ...(last ? { error: last.body } : {}),
      });
      await this.sleep(delay, signal);
    }
  }

  /** Take a provider's failure into account: its health, or that it does not carry the instrument. */
  private failed(topic: Topic, provider: MarketProvider, error: unknown): ContractError {
    const failure = toContractError(error, provider.id);
    if (countsAgainstHealth(failure.body.code)) this.options.registry.health.failure(provider.id, topic.req.exchange, failure.body.code);
    else topic.refused.add(provider.id);
    return failure;
  }

  private open(provider: MarketProvider, req: StreamRequest, signal: AbortSignal): Source {
    const own = new AbortController();
    const signals = provider.removed ? [signal, own.signal, provider.removed] : [signal, own.signal];
    const updates = this.updates(provider, req, AbortSignal.any(signals));
    return {
      provider,
      updates,
      stop: () => {
        own.abort();
        // A source nobody reads any more still has to clean up after itself.
        updates.return(undefined).catch(() => undefined);
      },
    };
  }

  /**
   * Feed the topic from one source until it fails or the topic stops. A
   * stand-in also ends when a better provider works again: the source of that
   * one is returned, already running.
   */
  private async serve(topic: Topic, source: Source, signal: AbortSignal): Promise<Source | null> {
    const done = new AbortController();
    const returned: { source: Source | null } = { source: null };
    if (this.better(topic, source.provider).length > 0) {
      void this.waitForBetter(topic, source.provider, AbortSignal.any([signal, done.signal])).then((better) => {
        if (!better) return;
        if (done.signal.aborted) return better.stop();
        returned.source = better;
        source.stop();
      });
    }
    try {
      if (source.first) this.deliver(topic, source.provider, source.first.transport, source.first.update);
      for await (const { transport, update } of source.updates) {
        if (signal.aborted || returned.source) break;
        this.deliver(topic, source.provider, transport, update);
      }
    } catch (error) {
      if (!returned.source) throw error;
    } finally {
      done.abort();
      source.stop();
    }
    return returned.source;
  }

  private better(topic: Topic, current: MarketProvider): MarketProvider[] {
    return this.options.registry.better(resolveRequest(topic.channel), current.id).filter((p) => !topic.refused.has(p.id) && !p.removed?.aborted);
  }

  /** Try the better providers now and then, beside the one serving; the first that delivers wins. */
  private async waitForBetter(topic: Topic, current: MarketProvider, signal: AbortSignal): Promise<Source | null> {
    for (;;) {
      await this.sleep(RETURN_MS, signal);
      for (const provider of this.better(topic, current)) {
        if (signal.aborted) return null;
        if (provider.removed?.aborted || this.options.registry.health.isDown(provider.id, topic.req.exchange)) continue;
        const source = this.open(provider, topic.req, topic.abort.signal);
        signal.addEventListener('abort', source.stop, { once: true });
        try {
          const first = await source.updates.next();
          if (provider.removed?.aborted) continue;
          if (!first.done && !signal.aborted) return { ...source, first: first.value };
        } catch (error) {
          if (!signal.aborted && !provider.removed?.aborted) this.failed(topic, provider, error);
        } finally {
          signal.removeEventListener('abort', source.stop);
        }
        source.stop();
      }
      if (signal.aborted) return null;
    }
  }

  private async *updates(provider: MarketProvider, req: StreamRequest, signal: AbortSignal): AsyncGenerator<Delivery> {
    const support = provider.capabilities().data[req.type];
    if (support?.stream === 'push' && provider.stream) {
      let delivered = false;
      try {
        for await (const update of provider.stream(req, signal)) {
          if (signal.aborted) return;
          delivered = true;
          yield { transport: 'push', update };
        }
        return;
      } catch (error) {
        if (signal.aborted) return;
        const failure = toContractError(error, provider.id);
        // The exchange cannot stream this: poll it instead, as the client used to.
        if (delivered || failure.body.code !== 'NOT_SUPPORTED' || !support.fetch) throw failure;
      }
    }
    yield* this.poll(provider, req, signal);
  }

  private async *poll(provider: MarketProvider, req: StreamRequest, signal: AbortSignal): AsyncGenerator<Delivery> {
    const interval = this.intervals[req.type];
    while (!signal.aborted) {
      let update: StreamUpdate;
      switch (req.type) {
        case 'ticker':
          update = { type: 'ticker', data: await provider.ticker(req) };
          break;
        case 'orderbook':
          update = { type: 'orderbook', data: await provider.orderBook(req) };
          break;
        case 'trades':
          update = { type: 'trades', data: await provider.trades(req) };
          break;
        case 'candles':
          update = { type: 'candles', data: await provider.candles({ ...req, timeframe: req.timeframe!, limit: POLLED_CANDLES }) };
          break;
      }
      if (signal.aborted) return;
      yield { transport: 'pull', update };
      await this.sleep(interval, signal);
    }
  }

  private deliver(topic: Topic, provider: MarketProvider, transport: Transport, update: StreamUpdate): void {
    if (topic.provider !== provider.id || topic.transport !== transport || topic.retrying) {
      const announce = topic.provider !== null || topic.retrying;
      topic.provider = provider.id;
      topic.transport = transport;
      topic.retrying = false;
      topic.bookStale = true;
      this.answerWaiting(topic);
      if (announce) this.publish(topic, { op: 'status', topic: topic.key, state: 'live', provider: provider.id });
    }
    topic.attempt = 0;
    this.options.registry.health.success(provider.id, topic.req.exchange);

    switch (update.type) {
      case 'ticker':
        topic.ticker = update.data;
        this.publish(topic, { op: 'ticker', topic: topic.key, data: update.data });
        return;
      case 'trades': {
        const fresh = update.data.trades.filter((t) => !topic.seenTrades.has(t.id));
        if (fresh.length === 0) return;
        for (const t of fresh) topic.seenTrades.add(t.id);
        if (topic.seenTrades.size > SEEN_TRADES) {
          const extra = topic.seenTrades.size - SEEN_TRADES;
          let i = 0;
          for (const id of topic.seenTrades) {
            if (i++ >= extra) break;
            topic.seenTrades.delete(id);
          }
        }
        this.publish(topic, { op: 'trades', topic: topic.key, data: { ...update.data, trades: fresh } });
        return;
      }
      case 'candles': {
        const changed = update.data.candles.filter((c) => {
          const known = topic.candles.get(c.ts_us);
          return !known || !sameCandle(known, c);
        });
        if (changed.length === 0) return;
        for (const c of changed) topic.candles.set(c.ts_us, c);
        if (topic.candles.size > KEPT_CANDLES) {
          const keep = [...topic.candles.keys()].sort((a, b) => a - b).slice(-KEPT_CANDLES);
          topic.candles = new Map(keep.map((ts) => [ts, topic.candles.get(ts)!]));
        }
        this.publish(topic, { op: 'candles', topic: topic.key, data: { ...update.data, candles: changed } });
        return;
      }
      case 'orderbook': {
        if (topic.book === null || topic.bookStale) {
          topic.book ??= new BookState();
          const seq = topic.book.reset(update.data);
          topic.bookStale = false;
          this.publish(topic, { op: 'book_snapshot', topic: topic.key, seq, data: topic.book.snapshot()! });
          return;
        }
        const delta = topic.book.apply(update.data);
        if (delta) this.publish(topic, { op: 'book_delta', topic: topic.key, data: delta });
        return;
      }
    }
  }
}
