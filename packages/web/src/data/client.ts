import { createSignal, type Accessor } from 'solid-js';
import { FOOTPRINT_MAX_BARS, ordersTopicOf, timeframeUs, topicOf } from '@profitmaker/types/contract';
import type {
  Balances,
  BookLevel,
  Candle,
  Candles,
  Footprint,
  FootprintTimeframe,
  Market,
  OrderBook,
  MyTrades,
  Order,
  Orders,
  OrdersChannel,
  Positions,
  StreamChannel,
  StreamServerMessage,
  Ticker,
  Timeframe,
  Trade,
  Trades,
  TsPrecision,
} from '@profitmaker/types/contract';
import { randomId } from '../lib/ids';
import { satisfies } from '../modules/semver';
import { ApiError, request, type ServerTarget } from '../server/http';
import type { Stream } from '../server/stream';
import type { FetchSettings } from '../state/connection';
import { BookSide, FootprintBars, mergeCandles, type FootprintView } from './structures';
import { MarketHistory } from './history';
import { TradeTape, type TradeGap } from './tape';

/**
 * The data client: market and account data for the widgets, from the server
 * only (the server picks and fails over between providers, unless the settings
 * name the one live data should come from).
 *
 * - One entry per key, counted: the first widget subscribes, the last one to
 *   leave unsubscribes.
 * - Messages change the raw data in place (book sides, a trade ring, merged
 *   candles); each entry's version moves at most once per animation frame,
 *   so a burst of messages costs one update of the screen.
 * - Order book and footprint updates carry seq; a gap asks the server for a
 *   fresh snapshot.
 * - The stream sends nothing of what passed while it was away. When it is back,
 *   trades and candles of the pause are read over REST, again and again while
 *   the answers are behind the stream; trades no answer had stay a marked gap.
 * - The stream is the default. While it is down past its quick retries (1, 2
 *   and 4 s), or when the user chose REST, the client polls REST v2 at the
 *   old intervals; entries say is_fallback while that is a fallback. When the
 *   stream comes back (it retries every 60 s), every entry subscribes again.
 * - Account data is polled over REST v2. Own open orders are read once, and
 *   from then on a server that can stream them says what changed; their poll
 *   comes back when it stops. A fill seen there reads the positions, fills and
 *   balances of the account at once.
 */

export type MarketKind = 'ticker' | 'orderbook' | 'trades' | 'candles' | 'footprint';

export interface MarketKey {
  exchange: string;
  market?: Market;
  symbol: string;
  type: MarketKind;
  /** Of candles or a footprint, each with its own list. */
  timeframe?: Timeframe | FootprintTimeframe;
  /** Pin a provider; omitted, the server picks and fails over. */
  provider?: string;
}

export type EntryStatus = 'connecting' | 'live' | 'retrying' | 'polling' | 'error';

export interface BookView {
  bids: BookLevel[];
  asks: BookLevel[];
  ts_us: number;
  ts_precision: TsPrecision;
}

export interface MarketHandle {
  readonly key: string;
  /** Moves once per frame in which the data changed. */
  version: Accessor<number>;
  status: Accessor<EntryStatus>;
  provider: Accessor<string | null>;
  /** push or pull on the stream, rest while polling. */
  transport: Accessor<'push' | 'pull' | 'rest' | null>;
  /** Polling REST because the stream is down (not because the user chose REST). */
  isFallback: Accessor<boolean>;
  error: Accessor<{ code: string; message: string } | null>;
  ticker: Accessor<Ticker | null>;
  /** A copy for the UI, made at most once per version. */
  book: Accessor<BookView | null>;
  /** The live sides, best first, changed in place: read them in the frame they are given, never keep or change them. */
  bookRaw: () => { bids: readonly BookLevel[]; asks: readonly BookLevel[] };
  /** Oldest first, a copy made at most once per version. */
  trades: Accessor<Trade[]>;
  /** Where the trades have a hole nothing could fill: between these moments some may be missing. Oldest first. */
  tradeGaps: Accessor<readonly TradeGap[]>;
  /** How precisely the source measured this trade's time (a batch says it; providers can differ). */
  tradePrecision: (t: Trade) => TsPrecision | undefined;
  /** Oldest first; the last one may still be open. */
  candles: Accessor<Candle[]>;
  /**
   * Candles and trades only: the read of the history has no answer yet. The
   * stream can send the open candle before it: that one alone is not the chart.
   */
  historyPending: Accessor<boolean>;
  /**
   * Candles and trades only: why the history was refused, null while it is
   * asked for or here. The refusal counts for the sign-in it was given to:
   * after another one the history is asked for again.
   */
  historyError: Accessor<{ code: string; message: string } | null>;
  /** Volume per price level and bar, a copy made at most once per version; null before the first data. */
  footprint: Accessor<FootprintView | null>;
  /**
   * Candles only: reads one more page of history before the oldest candle
   * (a chart scrolled to its left edge). Resolves the number of candles
   * added; 0 when the source has nothing older. Calls made while a read is
   * running share it.
   */
  loadEarlier(): Promise<number>;
  /** Bounded in-memory history recorder for order book and trades entries; null for other kinds. */
  history?: MarketHistory | null;
  release(): void;
}

export interface AccountKey {
  account_id: string;
  exchange: string;
  market?: Market;
  type: 'balances' | 'orders' | 'positions' | 'myTrades';
  /** Wallet to read (`balances` only, e.g. 'cross', 'isolated'). */
  wallet?: string;
  /** Orders, positions, fills, or isolated margin balances of one symbol only. */
  symbol?: string;
  /** Fills from this time on (µs); `myTrades` only. */
  since_us?: number;
}

/** Own orders and positions are polled this often while a widget shows them (balances follow the settings). */
export const TRADING_POLL_MS = 2000;
/** Own fills change less often and cost an exchange more to read: they are polled this often, and read at once after an own order. */
export const MY_TRADES_POLL_MS = 10_000;
/** The pause between a fill and the reading of what it changed: fills that follow at once share one. */
export const FILL_READ_MS = 200;
/** The pause before history that failed for a passing reason is asked for again. */
export const HISTORY_RETRY_MS = 5000;
/** The pauses between the reads of what the stream missed: the REST answers of some exchanges are up to a minute behind their streams. */
export const CATCH_UP_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 16_000, 32_000];
/** Most trades or candles read at once (the server's limit). */
export const MARKET_READ_LIMIT = 1000;
/** Most fills read at once (the server's limit). */
export const MY_TRADES_LIMIT = 1000;

export interface AccountHandle {
  readonly key: string;
  version: Accessor<number>;
  status: Accessor<EntryStatus>;
  error: Accessor<{ code: string; message: string } | null>;
  balances: Accessor<Balances | null>;
  orders: Accessor<Orders | null>;
  positions: Accessor<Positions | null>;
  myTrades: Accessor<MyTrades | null>;
  /**
   * When the data shown was read (µs, this browser's clock): the request went
   * out at `sent` and its answer came at `read`. For fills, the last page.
   */
  readSpan: Accessor<{ sent: number; read: number } | null>;
  /** Reads now instead of at the next poll (after an own order or cancel). */
  refresh(): void;
  /** Bounded in-memory history recorder for order book and trades entries; null for other kinds. */
  history?: MarketHistory | null;
  release(): void;
}

export interface DataClientOptions {
  stream: Stream;
  target: ServerTarget;
  fetchSettings: () => FetchSettings;
  /** Frame scheduler; requestAnimationFrame in a browser. */
  frame?: (fn: () => void) => void;
  tradesCapacity?: number;
  candlesMax?: number;
  /** Most candles an entry keeps once older pages were read (loadEarlier). */
  candlesHistoryMax?: number;
  /** Initial history asked over REST when a candles or trades entry starts. */
  historyLimits?: { candles: number; trades: number };
}

/** Refusals that mean "not from this provider": the server may still have another. */
const NOT_FROM_IT: ReadonlySet<string> = new Set(['BAD_SYMBOL', 'NO_PROVIDER', 'NOT_SUPPORTED', 'NOT_FOUND']);

/** The contract that brought the footprint, and what to say to a server from before it. */
const FOOTPRINT_CONTRACT = '>=1.19.0';
/** Own orders came to the stream with this contract version. */
const ORDERS_CONTRACT = '>=1.28.0';
const FOOTPRINT_NEEDS = 'The footprint needs Profitmaker server 3.70.0 or later. Update the server to see it.';

const reasonOf = (err: unknown) => ({ code: err instanceof ApiError ? err.code : 'INTERNAL', message: err instanceof Error ? err.message : String(err) });
const hasTimeframe = (type: MarketKind) => type === 'candles' || type === 'footprint';

/** Quick stream retries before polling starts (the stream's 1, 2 and 4 s). */
export const QUICK_RETRIES = 3;

export function marketKeyOf(k: MarketKey): string {
  return [k.provider ?? 'auto', k.exchange, k.market ?? 'spot', k.symbol, k.type, hasTimeframe(k.type) ? (k.timeframe ?? '1m') : ''].join(':');
}

interface MarketEntry {
  key: string;
  channel: Required<Pick<MarketKey, 'exchange' | 'market' | 'symbol' | 'type'>> & Pick<MarketKey, 'timeframe' | 'provider'>;
  refs: number;
  requestId: string | null;
  /** What was asked for on the stream, while a request or a topic is open. */
  asked: StreamChannel | null;
  /** The provider of the settings that does not carry this market. */
  refusedBy: string | null;
  topic: string | null;
  seq: number | null;
  resyncing: boolean;
  bids: BookSide;
  asks: BookSide;
  bookMeta: { ts_us: number; ts_precision: TsPrecision } | null;
  /** True after a stream drop, resync, or provider switch until the next book snapshot starts a new history stretch. */
  bookInterrupted: boolean;
  history: MarketHistory | null;
  tape: TradeTape;
  candles: Candle[];
  /** The last candle from before the stream stopped, until a read has reached back to it. */
  heldTo: number | null;
  /** How many candles the entry keeps: candlesMax, raised by older pages. */
  candlesCap: number;
  earlier: Promise<number> | null;
  /** The source had nothing older than the oldest candle. */
  noEarlier: boolean;
  footprint: FootprintBars;
  ticker: Ticker | null;
  poll: ReturnType<typeof setTimeout> | null;
  /** The reading of what the stream missed: one that runs, or the timer of the next. */
  catchUp: { timer: ReturnType<typeof setTimeout> | null } | null;
  historyLoaded: boolean;
  /** The history was asked for and has no final answer yet; read with the version. */
  historyPending: boolean;
  /** The final refusal of the history and the token it was asked with; read with the version. */
  historyRefusal: { code: string; message: string; token: string | undefined } | null;
  dirty: boolean;
  set: {
    version: (fn: (v: number) => number) => void;
    status: (v: EntryStatus) => void;
    provider: (v: string | null) => void;
    transport: (v: 'push' | 'pull' | 'rest' | null) => void;
    isFallback: (v: boolean) => void;
    error: (v: { code: string; message: string } | null) => void;
  };
  get: {
    version: Accessor<number>;
    status: Accessor<EntryStatus>;
    provider: Accessor<string | null>;
    transport: Accessor<'push' | 'pull' | 'rest' | null>;
    isFallback: Accessor<boolean>;
    error: Accessor<{ code: string; message: string } | null>;
  };
  cache: { bookAt: number; book: BookView | null; tradesAt: number; trades: Trade[]; gapsAt: number; gaps: readonly TradeGap[]; candlesAt: number; candles: Candle[]; footprintAt: number; footprint: FootprintView | null };
}

interface AccountEntry {
  key: string;
  channel: AccountKey;
  refs: number;
  poll: ReturnType<typeof setTimeout> | null;
  balances: Balances | null;
  orders: Orders | null;
  positions: Positions | null;
  myTrades: MyTrades | null;
  /** Fills read so far while more pages follow; shown once the last page is in. */
  staged: MyTrades['trades'] | null;
  span: { sent: number; read: number } | null;
  /** The newest read or push: an older read that ends later does not write. */
  ticket: number;
  /** Open orders on the stream: what was asked for, and whether the server tells of changes (then they are not polled). */
  follow: { channel: OrdersChannel; id: string; live: boolean } | null;
  /** The server refused to stream these orders; asked again on the next connection or token. */
  refused: boolean;
  /** One read now; the next poll is scheduled after it. */
  run: () => Promise<void>;
  set: { version: (fn: (v: number) => number) => void; status: (v: EntryStatus) => void; error: (v: { code: string; message: string } | null) => void };
  get: { version: Accessor<number>; status: Accessor<EntryStatus>; error: Accessor<{ code: string; message: string } | null> };
}

export type DataClient = ReturnType<typeof createDataClient>;

export function createDataClient(opts: DataClientOptions) {
  const { stream, target } = opts;
  const frame = opts.frame ?? ((fn: () => void) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => fn()) : setTimeout(fn, 16)));
  const tradesCapacity = opts.tradesCapacity ?? 1000;
  /** The precision of each kept trade, by object: a batch says it, and a failover can change it. */
  const tradePrecisions = new WeakMap<Trade, TsPrecision>();
  const markPrecision = (trades: readonly Trade[], p: TsPrecision) => {
    for (const t of trades) tradePrecisions.set(t, p);
  };
  const candlesMax = opts.candlesMax ?? 2000;
  const candlesHistoryMax = Math.max(candlesMax, opts.candlesHistoryMax ?? 10_000);
  const history = opts.historyLimits ?? { candles: 500, trades: 500 };

  const entries = new Map<string, MarketEntry>();
  const byRequest = new Map<string, MarketEntry>();
  const byTopic = new Map<string, MarketEntry>();
  const accounts = new Map<string, AccountEntry>();
  /** The account entries that asked for their orders on the stream, by request until the server answers, then by topic. */
  const following = new Map<string, AccountEntry>();
  const dirty = new Set<MarketEntry>();
  let framePending = false;
  let polling = false;
  /** The last poll failed: the first answered one says the server is back, and the stream need not wait for its turn. */
  let pollsFail = false;
  const offs: Array<() => void> = [];

  // ---- frames ---------------------------------------------------------------

  function touch(e: MarketEntry) {
    e.dirty = true;
    dirty.add(e);
    if (framePending) return;
    framePending = true;
    frame(() => {
      framePending = false;
      const batch = [...dirty];
      dirty.clear();
      for (const x of batch) {
        x.dirty = false;
        x.set.version((v) => v + 1);
      }
    });
  }

  // ---- stream ---------------------------------------------------------------

  const streamWanted = () => opts.fetchSettings().method === 'websocket';
  const streamUp = () => stream.state() === 'open';

  /** The entry's own pin, else the provider of the settings unless it does not carry this market. */
  function providerFor(e: MarketEntry): string | undefined {
    if (e.channel.provider) return e.channel.provider;
    const chosen = opts.fetchSettings().provider;
    return chosen !== null && chosen !== e.refusedBy ? chosen : undefined;
  }

  /** A server from before the footprint; false while its contract is not known yet. */
  const lacksFootprint = () => {
    const spoken = stream.contractVersion();
    return spoken !== null && !satisfies(spoken, FOOTPRINT_CONTRACT);
  };

  function subscribeOnStream(e: MarketEntry) {
    if (!streamWanted() || !streamUp() || e.requestId) return;
    if (e.channel.type === 'footprint' && lacksFootprint()) {
      // It would refuse the message without naming the request, and the widget would wait forever.
      e.set.error({ code: 'NOT_SUPPORTED', message: FOOTPRINT_NEEDS });
      e.set.status('error');
      return;
    }
    const id = randomId('s-');
    const provider = providerFor(e);
    const { exchange, market, symbol, type, timeframe } = e.channel;
    const channel: StreamChannel = { exchange, market, symbol, type, ...(hasTimeframe(type) ? { timeframe: timeframe ?? '1m' } : {}), ...(provider ? { provider } : {}) };
    if (!stream.send({ op: 'subscribe', id, channel })) return;
    e.requestId = id;
    e.asked = channel;
    byRequest.set(id, e);
  }

  /** Leaves the entry's topic, also one the server has not answered for yet. */
  function leaveStream(e: MarketEntry) {
    if (e.asked) stream.send({ op: 'unsubscribe', topic: e.topic ?? topicOf(e.asked) });
    forgetStream(e);
  }

  function forgetStream(e: MarketEntry) {
    if (e.requestId) byRequest.delete(e.requestId);
    if (e.topic) byTopic.delete(e.topic);
    e.requestId = null;
    e.asked = null;
    e.topic = null;
    e.seq = null;
    e.resyncing = false;
  }

  function onMessage(m: StreamServerMessage) {
    if (onOrdersMessage(m)) return;
    switch (m.op) {
      case 'subscribed': {
        const e = byRequest.get(m.id);
        if (!e) return; // left meanwhile: its unsubscribe is on the way
        byRequest.delete(m.id);
        e.requestId = null;
        e.topic = m.topic;
        byTopic.set(m.topic, e);
        const prevProvider = e.get.provider();
        if (prevProvider !== null && prevProvider !== m.provider) {
          e.bookInterrupted = true;
          e.history?.markGap();
        }
        e.set.provider(m.provider);
        e.set.transport(m.transport);
        e.set.isFallback(false);
        e.set.status('live');
        e.set.error(null);
        stopPoll(e);
        if (e.historyLoaded) void readMissed(e);
        else loadHistory(e); // it failed before: the page was not signed in, or the server was away
        return;
      }
      case 'book_snapshot': {
        const e = byTopic.get(m.topic);
        if (!e) return;
        e.bids.replace(m.data.bids);
        e.asks.replace(m.data.asks);
        e.bookMeta = { ts_us: m.data.ts_us, ts_precision: m.data.ts_precision };
        e.seq = m.seq;
        const newStretch = e.resyncing || e.bookInterrupted;
        e.resyncing = false;
        e.bookInterrupted = false;
        e.history?.recordBookSnapshot({ bids: e.bids.levels, asks: e.asks.levels, ts_us: m.data.ts_us, ts_precision: m.data.ts_precision, seq: m.seq }, { newStretch });
        touch(e);
        return;
      }
      case 'book_delta': {
        const e = byTopic.get(m.topic);
        if (!e || e.resyncing) return;
        if (e.seq === null || m.data.seq !== e.seq + 1) {
          e.resyncing = true;
          e.bookInterrupted = true;
          e.history?.markGap();
          stream.send({ op: 'resync', topic: m.topic });
          return;
        }
        e.seq = m.data.seq;
        for (const [p, a] of m.data.bids) e.bids.set(p, a);
        for (const [p, a] of m.data.asks) e.asks.set(p, a);
        e.bookMeta = { ts_us: m.data.ts_us, ts_precision: m.data.ts_precision };
        e.history?.recordBookDelta({ bids: m.data.bids, asks: m.data.asks, ts_us: m.data.ts_us, ts_precision: m.data.ts_precision, seq: m.data.seq }, { bids: e.bids.levels, asks: e.asks.levels });
        touch(e);
        return;
      }
      case 'trades': {
        const e = byTopic.get(m.topic);
        if (!e) return;
        markPrecision(m.data.trades, m.data.ts_precision);
        e.history?.recordTrades(m.data.trades);
        if (e.tape.live(m.data.trades) > 0) touch(e);
        if (e.tape.waiting && !e.catchUp && e.historyLoaded && !e.historyPending) readMissedLater(e, 0);
        return;
      }
      case 'candles': {
        const e = byTopic.get(m.topic);
        if (!e) return;
        mergeCandles(e.candles, m.data.candles, e.candlesCap);
        touch(e);
        return;
      }
      case 'footprint': {
        const e = byTopic.get(m.topic);
        if (!e || (e.resyncing && !m.snapshot)) return;
        if (m.snapshot) {
          e.footprint.replace(m.data);
          e.resyncing = false;
        } else if (e.seq === null || m.seq !== e.seq + 1) {
          e.resyncing = true;
          stream.send({ op: 'resync', topic: m.topic });
          return;
        } else e.footprint.apply(m.data);
        e.seq = m.seq;
        touch(e);
        return;
      }
      case 'ticker': {
        const e = byTopic.get(m.topic);
        if (!e) return;
        e.ticker = m.data;
        touch(e);
        return;
      }
      case 'status': {
        const e = byTopic.get(m.topic);
        if (!e) return;
        e.set.status(m.state === 'live' ? 'live' : 'retrying');
        if (m.provider) e.set.provider(m.provider);
        e.set.error(m.error ? { code: m.error.code, message: m.error.message } : null);
        // The server lost its own stream, or has another one: a pause for the topic as well.
        interrupted(e);
        if (m.state === 'live') void readMissed(e);
        return;
      }
      case 'error': {
        const e = m.id ? byRequest.get(m.id) : m.topic ? byTopic.get(m.topic) : undefined;
        if (!e) return;
        const chosen = e.channel.provider ? undefined : e.asked?.provider;
        if (m.fatal && chosen && NOT_FROM_IT.has(m.error.code)) {
          // The provider of the settings does not carry this market: the server picks one that does.
          e.refusedBy = chosen;
          forgetStream(e);
          subscribeOnStream(e);
          return;
        }
        e.set.error({ code: m.error.code, message: m.error.message });
        if (m.fatal) {
          forgetStream(e);
          e.set.status('error');
        }
        return;
      }
      default:
        return;
    }
  }

  /** The socket said hello: every topic of the old socket is gone. */
  function onHello() {
    polling = false;
    for (const e of entries.values()) {
      forgetStream(e);
      interrupted(e);
      e.refusedBy = null; // another server, or the same one with other providers
      if (streamWanted()) subscribeOnStream(e);
      else if (e.poll && e.get.error()?.code === 'UNAUTHORIZED') {
        // Somebody signed in: ask now, not at the next turn of the poll.
        stopPoll(e);
        e.set.error(null);
      }
    }
    if (!streamWanted()) startPollingAll(false);
  }

  /** The socket closed: wait for the quick retries, then poll. */
  function onStreamDown() {
    for (const e of entries.values()) {
      forgetStream(e);
      interrupted(e);
      if (e.get.status() !== 'polling') e.set.status('connecting');
    }
    if (stream.failures() > QUICK_RETRIES || !streamWanted()) startPollingAll(streamWanted());
  }

  // ---- REST -----------------------------------------------------------------

  // A footprint is made of the trades and is read as often as they are.
  const intervalOf = (type: MarketKind) => opts.fetchSettings().rest_intervals_ms[type === 'footprint' ? 'trades' : type];

  function query(e: MarketEntry, extra: Record<string, string | number | undefined> = {}) {
    return { exchange: e.channel.exchange, market: e.channel.market, symbol: e.channel.symbol, provider: e.channel.provider, ...extra };
  }

  /**
   * One REST read. History asks for the full depth; a poll and a read of what
   * the stream missed ask for the candles since the last one, and the latter
   * for as many trades as there are to get.
   */
  async function fetchOnce(e: MarketEntry, why: 'poll' | 'history' | 'missed'): Promise<void> {
    switch (e.channel.type) {
      case 'ticker': {
        e.ticker = await request<Ticker>(target, 'GET', '/api/v2/market/ticker', undefined, { query: query(e) });
        break;
      }
      case 'orderbook': {
        const b = await request<OrderBook>(target, 'GET', '/api/v2/market/orderbook', undefined, { query: query(e) });
        e.bids.replace(b.bids);
        e.asks.replace(b.asks);
        e.bookMeta = { ts_us: b.ts_us, ts_precision: b.ts_precision };
        e.history?.recordBookSnapshot({ bids: e.bids.levels, asks: e.asks.levels, ts_us: b.ts_us, ts_precision: b.ts_precision, seq: null }, { newStretch: e.bookInterrupted });
        e.bookInterrupted = false;
        break;
      }
      case 'trades': {
        const t = await request<Trades>(target, 'GET', '/api/v2/market/trades', undefined, { query: query(e, { limit: why === 'missed' ? MARKET_READ_LIMIT : history.trades }) });
        markPrecision(t.trades, t.ts_precision);
        e.history?.recordTrades(t.trades);
        e.tape.read(t.trades);
        break;
      }
      case 'candles': {
        const timeframe = (e.channel.timeframe ?? '1m') as Timeframe;
        const held = e.heldTo ?? e.candles.at(-1)?.ts_us ?? null;
        const since = held === null ? 0 : Math.max(0, Math.ceil((Date.now() * 1000 - held) / timeframeUs(timeframe)));
        const c = await request<Candles>(target, 'GET', '/api/v2/market/candles', undefined, {
          query: query(e, { timeframe, limit: held === null || why === 'history' ? history.candles : Math.min(MARKET_READ_LIMIT, since + 10) }),
        });
        const oldest = c.candles.reduce((min, x) => Math.min(min, x.ts_us), Infinity);
        if (held !== null && oldest !== Infinity && oldest > held + timeframeUs(timeframe)) dropCandlesBefore(e, oldest);
        mergeCandles(e.candles, c.candles, e.candlesCap);
        break;
      }
      case 'footprint': {
        if (lacksFootprint()) throw new ApiError('NOT_SUPPORTED', FOOTPRINT_NEEDS, 0, false);
        const f = await request<Footprint>(target, 'GET', '/api/v2/market/footprint', undefined, {
          query: query(e, { timeframe: e.channel.timeframe ?? '1m', limit: FOOTPRINT_MAX_BARS }),
        });
        e.footprint.replace(f);
        break;
      }
    }
    touch(e);
  }

  /** A chart does not show a hole between its candles: the ones before it go, and loadEarlier reads them again. */
  function dropCandlesBefore(e: MarketEntry, ts_us: number) {
    e.candles = e.candles.filter((x) => x.ts_us >= ts_us);
    e.noEarlier = false;
  }

  // ---- what the stream missed -------------------------------------------------

  /** The stream stopped, or starts anew: what it sends next does not follow on what the entry holds. */
  function interrupted(e: MarketEntry) {
    stopCatchUp(e);
    e.tape.interrupt();
    e.bookInterrupted = true;
    e.history?.markGap();
    e.heldTo ??= e.candles.at(-1)?.ts_us ?? null;
  }

  function stopCatchUp(e: MarketEntry) {
    if (e.catchUp?.timer) clearTimeout(e.catchUp.timer);
    e.catchUp = null;
  }

  /** Reads the trades or candles of a pause; `tries` were made after it already. */
  async function readMissed(e: MarketEntry, tries = 0): Promise<void> {
    if ((e.channel.type !== 'candles' && e.channel.type !== 'trades') || !e.historyLoaded || e.historyPending) return;
    stopCatchUp(e);
    const run = { timer: null };
    e.catchUp = run;
    let failure: unknown = null;
    try {
      await fetchOnce(e, 'missed');
    } catch (err) {
      failure = err;
    }
    if (e.catchUp !== run) return; // released, polled or interrupted again meanwhile
    e.catchUp = null;
    if (failure === null) {
      e.heldTo = null;
      if (!e.tape.waiting) return;
    } else {
      console.warn(`[data] what ${e.key} missed was not read: ${failure instanceof Error ? failure.message : String(failure)}`);
      if (!(failure instanceof ApiError && failure.retryable)) return missedForGood(e);
    }
    readMissedLater(e, tries);
  }

  function readMissedLater(e: MarketEntry, tries: number) {
    const delay = CATCH_UP_DELAYS_MS[tries];
    if (delay === undefined) return missedForGood(e);
    e.catchUp = { timer: setTimeout(() => void readMissed(e, tries + 1), delay) };
  }

  /** No answer came or none reached far enough: the tape marks the gap; candles with a hole are no history, it is asked for anew. */
  function missedForGood(e: MarketEntry) {
    e.tape.giveUp();
    if (e.heldTo !== null) {
      e.historyLoaded = false;
      loadHistory(e);
    }
    touch(e);
  }

  // ---- history ----------------------------------------------------------------

  /** One page of candles before the oldest one; see MarketHandle.loadEarlier. */
  function loadEarlier(e: MarketEntry): Promise<number> {
    // At the history cap an older page would only push itself out again.
    if (e.channel.type !== 'candles' || e.noEarlier || e.candles.length === 0 || e.candles.length >= candlesHistoryMax) return Promise.resolve(0);
    if (e.earlier) return e.earlier;
    const oldest = e.candles[0]!.ts_us;
    const timeframe = (e.channel.timeframe ?? '1m') as Timeframe;
    const run = async (): Promise<number> => {
      const c = await request<Candles>(target, 'GET', '/api/v2/market/candles', undefined, {
        query: query(e, { timeframe, since_us: Math.max(0, oldest - history.candles * timeframeUs(timeframe)), limit: history.candles }),
      });
      // The entry may have closed while the read ran, or its oldest candles went: the page would not join.
      if (entries.get(e.key) !== e || e.candles[0]?.ts_us !== oldest) return 0;
      // The newest of the older candles, as many as the cap leaves room for.
      const older = c.candles.filter((x) => x.ts_us < oldest).slice(-Math.max(0, candlesHistoryMax - e.candles.length));
      if (older.length === 0) {
        e.noEarlier = true;
        return 0;
      }
      e.candlesCap = Math.min(candlesHistoryMax, Math.max(e.candlesCap, e.candles.length + older.length));
      const before = e.candles.length;
      mergeCandles(e.candles, older, e.candlesCap);
      touch(e);
      return e.candles.length - before;
    };
    const p = run().finally(() => {
      e.earlier = null;
    });
    e.earlier = p;
    return p;
  }

  /**
   * History the stream does not send: recent trades and candles, once per
   * entry. A read that failed is made again when the entry is subscribed the
   * next time (after a sign-in, a reconnect), and soon after a passing failure.
   * A page also asks for history while it still signs in: a refusal that comes
   * when there is another token already is not final.
   */
  function loadHistory(e: MarketEntry) {
    if (e.historyLoaded || (e.channel.type !== 'candles' && e.channel.type !== 'trades')) return;
    const asked = target.token();
    if (!asked) {
      // Signed out: the server refuses every read without a token, so none is made.
      e.historyPending = false;
      e.historyRefusal = { code: 'UNAUTHORIZED', message: 'Access token required', token: asked };
      touch(e);
      return;
    }
    e.historyLoaded = true;
    e.historyPending = true;
    fetchOnce(e, 'history').then(
      () => {
        e.historyPending = false; // shown with the version the read has just marked
        e.historyRefusal = null;
        e.heldTo = null;
        if (e.tape.waiting && e.topic && !e.catchUp) readMissedLater(e, 0);
      },
      (err: unknown) => {
        e.historyLoaded = false;
        console.warn(`[data] history of ${e.key} failed: ${err instanceof Error ? err.message : String(err)}`);
        if (target.token() !== asked && entries.get(e.key) === e) {
          loadHistory(e);
          return;
        }
        if (err instanceof ApiError && err.retryable) {
          setTimeout(() => {
            // While the entry is polled, the poll reads what is missing.
            if (entries.get(e.key) === e && e.get.status() !== 'polling') loadHistory(e);
          }, HISTORY_RETRY_MS);
          return;
        }
        e.historyPending = false;
        e.historyRefusal = { ...reasonOf(err), token: asked };
        touch(e);
      },
    );
  }

  /** The open socket took a renewed token: the topics stay, a history refused to the old token is asked for again. */
  function onRenewed() {
    for (const e of entries.values()) if (e.historyRefusal && e.get.status() !== 'polling') loadHistory(e);
    followAll();
  }

  function stopPoll(e: MarketEntry) {
    if (e.poll) clearTimeout(e.poll);
    e.poll = null;
  }

  function startPoll(e: MarketEntry, fallback: boolean) {
    stopPoll(e);
    stopCatchUp(e);
    e.set.status('polling');
    e.set.transport('rest');
    e.set.isFallback(fallback);
    const tick = async () => {
      if (!entries.has(e.key)) return;
      try {
        await fetchOnce(e, e.historyRefusal !== null ? 'history' : 'poll');
        e.historyPending = false;
        e.historyRefusal = null;
        e.heldTo = null;
        e.set.error(null);
        if (pollsFail) stream.retryNow();
        pollsFail = false;
      } catch (err) {
        e.set.error(reasonOf(err));
        pollsFail = true;
      }
      if (entries.has(e.key) && e.get.status() === 'polling') e.poll = setTimeout(() => void tick(), intervalOf(e.channel.type));
    };
    void tick();
  }

  function startPollingAll(fallback: boolean) {
    polling = true;
    for (const e of entries.values()) if (!e.poll) startPoll(e, fallback);
  }

  // ---- account --------------------------------------------------------------

  const ACCOUNT_PATHS = {
    balances: '/api/v2/account/balances',
    orders: '/api/v2/account/orders',
    positions: '/api/v2/account/positions',
    myTrades: '/api/v2/account/my-trades',
  } as const;
  const accountPollMs = (type: AccountKey['type']) =>
    type === 'balances' ? opts.fetchSettings().rest_intervals_ms.balance : type === 'myTrades' ? MY_TRADES_POLL_MS : TRADING_POLL_MS;

  function accountRunner(a: AccountEntry): () => Promise<void> {
    // An entry released and created again under the same key is a new object:
    // the old one's runner must not carry on next to it.
    const current = () => accounts.get(a.key) === a;
    return async () => {
      if (!current()) return;
      if (a.poll) clearTimeout(a.poll);
      a.poll = null;
      const t = ++a.ticket;
      const c = a.channel;
      const symbol = c.symbol
        ? c.type === 'positions'
          ? { symbols: c.symbol }
          : c.type === 'balances'
            ? c.wallet === 'isolated'
              ? { symbol: c.symbol }
              : {}
            : { symbol: c.symbol }
        : {};
      const wallet = c.type === 'balances' && c.wallet ? { wallet: c.wallet } : {};
      // Fills are read on from the newest one already held (the same time
      // again, as another fill can share it), so a poll reads only what is
      // new and a day of more fills than one page still comes in whole.
      const held = a.staged ?? a.myTrades?.trades;
      const from = held?.length ? held[held.length - 1]!.ts_us : c.since_us;
      const fills = c.type === 'myTrades' ? { since_us: from, limit: MY_TRADES_LIMIT } : {};
      let more = false;
      const sent = Date.now() * 1000;
      try {
        const out = await request<Balances | Orders | Positions | MyTrades>(target, 'GET', ACCOUNT_PATHS[c.type], undefined, {
          query: { account_id: c.account_id, exchange: c.exchange, market: c.market, ...wallet, ...symbol, ...fills },
        });
        if (t !== a.ticket) return;
        if (c.type === 'balances') a.balances = out as Balances;
        else if (c.type === 'orders') a.orders = out as Orders;
        else if (c.type === 'positions') a.positions = out as Positions;
        else {
          const page = out as MyTrades;
          const seen = new Set(held?.map((f) => f.id));
          const fresh = page.trades.filter((f) => !seen.has(f.id) && (c.since_us === undefined || f.ts_us >= c.since_us)).sort((x, y) => x.ts_us - y.ts_us);
          const all = fresh.length || !held ? [...(held ?? []), ...fresh] : held;
          more = page.trades.length >= MY_TRADES_LIMIT && fresh.length > 0;
          // A day is shown whole: pages that follow at once are staged first.
          if (more) a.staged = all;
          else {
            a.staged = null;
            a.myTrades = { account_id: page.account_id, trades: all };
          }
        }
        if (!more) a.span = { sent, read: Date.now() * 1000 };
        if (!a.follow?.live) {
          a.set.error(null);
          a.set.status('polling');
        }
        // A full page of fills is shown with the pages that follow it at once, never a day in part.
        if (!more) a.set.version((v) => v + 1);
      } catch (err) {
        // The stream still tells of these orders: a failed extra read changes nothing.
        if (t !== a.ticket || a.follow?.live) return;
        a.set.error({ code: err instanceof ApiError ? err.code : 'INTERNAL', message: err instanceof Error ? err.message : String(err) });
        a.set.status('error');
      }
      if (current() && t === a.ticket && !a.follow?.live) a.poll = setTimeout(() => void a.run(), more ? 0 : accountPollMs(c.type));
    };
  }

  // ---- own orders on the stream -----------------------------------------------

  const orderKey = (o: Order) => `${o.symbol}\n${o.id}`;

  /** Asks the server to tell of these orders. Until it does, and wherever it cannot, they are polled. */
  function followOrders(a: AccountEntry) {
    if (a.channel.type !== 'orders' || a.follow || a.refused || !streamWanted() || !streamUp() || stream.userId() === null) return;
    const spoken = stream.contractVersion();
    // An older server would refuse the message without naming the request.
    if (spoken === null || !satisfies(spoken, ORDERS_CONTRACT)) return;
    const { account_id, exchange, market, symbol } = a.channel;
    const channel: OrdersChannel = { type: 'orders', account_id, exchange, market: market ?? 'spot', ...(symbol ? { symbol } : {}) };
    const id = randomId('o-');
    if (!stream.send({ op: 'subscribe', id, channel })) return;
    a.follow = { channel, id, live: false };
    following.set(id, a);
  }

  /** Asks again for all that is not followed: on a new connection or with a new token the answer may be another. */
  function followAll() {
    for (const a of accounts.values()) {
      a.refused = false;
      followOrders(a);
    }
  }

  /** Forgets the subscription; the poll goes on from here, at once where the stream had taken its place. */
  function unfollow(a: AccountEntry, tell: boolean) {
    if (!a.follow) return;
    const { channel, id, live } = a.follow;
    const topic = ordersTopicOf(channel);
    if (tell) stream.send({ op: 'unsubscribe', topic });
    following.delete(id);
    if (following.get(topic) === a) following.delete(topic);
    a.follow = null;
    if (live) void a.run();
  }

  function unfollowAll(tell: boolean) {
    for (const a of accounts.values()) unfollow(a, tell);
  }

  /** Whether the message was about own orders. */
  function onOrdersMessage(m: StreamServerMessage): boolean {
    switch (m.op) {
      case 'subscribed': {
        const a = following.get(m.id);
        if (!a) return false;
        following.delete(m.id);
        following.set(m.topic, a);
        return true;
      }
      case 'orders': {
        const a = following.get(m.topic);
        if (a?.follow) takeOrders(a, m.data, m.snapshot);
        return true;
      }
      case 'status': {
        const a = following.get(m.topic);
        if (!a) return false;
        // Before the first list the poll says how it is.
        if (a.follow?.live) {
          a.set.status(m.state === 'live' ? 'live' : 'retrying');
          a.set.error(m.error ? { code: m.error.code, message: m.error.message } : null);
        }
        return true;
      }
      case 'error': {
        const a = following.get(m.id ?? m.topic ?? '');
        if (!a) return false;
        if (m.fatal) {
          a.refused = true;
          unfollow(a, false);
        }
        return true;
      }
      default:
        return false;
    }
  }

  /** The whole list, or the orders that changed. Only open ones are kept, as in the list the poll reads. */
  function takeOrders(a: AccountEntry, news: Orders, whole: boolean) {
    const before = a.orders && new Map(a.orders.orders.map((o) => [orderKey(o), o]));
    const kept = new Map(whole ? [] : before);
    for (const o of news.orders) {
      if (o.status === 'open') kept.set(orderKey(o), o);
      else kept.delete(orderKey(o));
    }
    // More of an order is filled, or it is gone and nobody could say how it ended.
    const filled =
      before !== null &&
      (news.orders.some((o) => o.filled > (before.get(orderKey(o))?.filled ?? 0)) || (whole && [...before.keys()].some((k) => !kept.has(k))));
    if (a.poll) clearTimeout(a.poll);
    a.poll = null;
    a.ticket++;
    a.follow!.live = true;
    a.orders = { account_id: news.account_id, orders: [...kept.values()] };
    const now = Date.now() * 1000;
    a.span = { sent: now, read: now };
    a.set.error(null);
    a.set.status('live');
    a.set.version((v) => v + 1);
    if (filled) readAfterFill(a.channel);
  }

  /** When an account was last read after a fill, and the reading that waits. */
  const fillReads = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> | null }>();

  /** Reads what a fill changed, soon after it, yet not more often than the poll reads own orders. */
  function readAfterFill({ account_id, exchange }: AccountKey) {
    const key = `${account_id}:${exchange}`;
    const read = fillReads.get(key) ?? { at: 0, timer: null };
    if (read.timer) return;
    fillReads.set(key, read);
    read.timer = setTimeout(() => {
      read.timer = null;
      read.at = Date.now();
      for (const a of accounts.values()) {
        const c = a.channel;
        if (c.account_id === account_id && c.exchange === exchange && c.type !== 'orders') void a.run();
      }
    }, Math.max(FILL_READ_MS, read.at + TRADING_POLL_MS - Date.now()));
  }

  // ---- public ---------------------------------------------------------------

  function market(k: MarketKey): MarketHandle {
    const key = marketKeyOf(k);
    let e = entries.get(key);
    if (!e) {
      const [version, setVersion] = createSignal(0);
      const [status, setStatus] = createSignal<EntryStatus>('connecting');
      const [provider, setProvider] = createSignal<string | null>(null);
      const [transport, setTransport] = createSignal<'push' | 'pull' | 'rest' | null>(null);
      const [isFallback, setIsFallback] = createSignal(false);
      const [error, setError] = createSignal<{ code: string; message: string } | null>(null);
      const created: MarketEntry = {
        key,
        channel: { exchange: k.exchange, market: k.market ?? 'spot', symbol: k.symbol, type: k.type, ...(k.timeframe ? { timeframe: k.timeframe } : {}), ...(k.provider ? { provider: k.provider } : {}) },
        refs: 0,
        requestId: null,
        asked: null,
        refusedBy: null,
        topic: null,
        seq: null,
        resyncing: false,
        bids: new BookSide(true),
        asks: new BookSide(false),
        bookMeta: null,
        bookInterrupted: false,
        history: k.type === 'orderbook' || k.type === 'trades' ? new MarketHistory() : null,
        tape: new TradeTape(tradesCapacity),
        candles: [],
        heldTo: null,
        candlesCap: candlesMax,
        earlier: null,
        noEarlier: false,
        footprint: new FootprintBars(FOOTPRINT_MAX_BARS),
        ticker: null,
        poll: null,
        catchUp: null,
        historyLoaded: false,
        historyPending: false,
        historyRefusal: null,
        dirty: false,
        set: { version: setVersion, status: setStatus, provider: setProvider, transport: setTransport, isFallback: setIsFallback, error: setError },
        get: { version, status, provider, transport, isFallback, error },
        cache: { bookAt: -1, book: null, tradesAt: -1, trades: [], gapsAt: -1, gaps: [], candlesAt: -1, candles: [], footprintAt: -1, footprint: null },
      };
      e = created;
      entries.set(key, e);
      loadHistory(e);
      if (polling || !streamWanted()) startPoll(e, streamWanted());
      else subscribeOnStream(e);
    }
    e.refs++;
    const entry = e;
    let released = false;
    return {
      key,
      version: entry.get.version,
      status: entry.get.status,
      provider: entry.get.provider,
      transport: entry.get.transport,
      isFallback: entry.get.isFallback,
      error: entry.get.error,
      ticker: () => {
        entry.get.version();
        return entry.ticker;
      },
      book: () => {
        const v = entry.get.version();
        if (entry.cache.bookAt !== v) {
          entry.cache.bookAt = v;
          entry.cache.book = entry.bookMeta ? { bids: entry.bids.snapshot(), asks: entry.asks.snapshot(), ...entry.bookMeta } : null;
        }
        return entry.cache.book;
      },
      bookRaw: () => ({ bids: entry.bids.levels, asks: entry.asks.levels }),
      tradePrecision: (t) => tradePrecisions.get(t),
      trades: () => {
        const v = entry.get.version();
        if (entry.cache.tradesAt !== v) {
          entry.cache.tradesAt = v;
          entry.cache.trades = entry.tape.toArray();
        }
        return entry.cache.trades;
      },
      tradeGaps: () => {
        const v = entry.get.version();
        if (entry.cache.gapsAt !== v) {
          entry.cache.gapsAt = v;
          entry.cache.gaps = entry.tape.gaps();
        }
        return entry.cache.gaps;
      },
      candles: () => {
        const v = entry.get.version();
        if (entry.cache.candlesAt !== v) {
          entry.cache.candlesAt = v;
          entry.cache.candles = entry.candles.slice();
        }
        return entry.cache.candles;
      },
      historyPending: () => {
        entry.get.version();
        return entry.historyPending || (entry.historyRefusal !== null && entry.historyRefusal.token !== target.token());
      },
      historyError: () => {
        entry.get.version();
        const r = entry.historyRefusal;
        return r && r.token === target.token() ? { code: r.code, message: r.message } : null;
      },
      footprint: () => {
        const v = entry.get.version();
        if (entry.cache.footprintAt !== v) {
          entry.cache.footprintAt = v;
          entry.cache.footprint = entry.footprint.snapshot();
        }
        return entry.cache.footprint;
      },
      loadEarlier: () => loadEarlier(entry),
      history: entry.history,
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        if (entry.refs > 0) return;
        entries.delete(key);
        entry.history?.clear();
        stopPoll(entry);
        stopCatchUp(entry);
        dirty.delete(entry);
        leaveStream(entry);
      },
    };
  }

  function account(k: AccountKey): AccountHandle {
    const key = ['account', k.account_id, k.exchange, k.market ?? '', k.type, k.wallet ?? '', k.symbol ?? '', k.since_us ?? ''].join(':');
    let a = accounts.get(key);
    if (!a) {
      const [version, setVersion] = createSignal(0);
      const [status, setStatus] = createSignal<EntryStatus>('connecting');
      const [error, setError] = createSignal<{ code: string; message: string } | null>(null);
      const created: AccountEntry = {
        key,
        channel: k,
        refs: 0,
        poll: null,
        balances: null,
        orders: null,
        positions: null,
        myTrades: null,
        staged: null,
        span: null,
        ticket: 0,
        follow: null,
        refused: false,
        run: async () => {},
        set: { version: setVersion, status: setStatus, error: setError },
        get: { version, status, error },
      };
      created.run = accountRunner(created);
      a = created;
      accounts.set(key, a);
      void a.run();
      followOrders(a);
    }
    a.refs++;
    const entry = a;
    let released = false;
    return {
      key,
      version: entry.get.version,
      status: entry.get.status,
      error: entry.get.error,
      balances: () => (entry.get.version(), entry.balances),
      orders: () => (entry.get.version(), entry.orders),
      positions: () => (entry.get.version(), entry.positions),
      myTrades: () => (entry.get.version(), entry.myTrades),
      readSpan: () => (entry.get.version(), entry.span),
      refresh: () => void entry.run(),
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        if (entry.refs > 0) return;
        accounts.delete(key);
        unfollow(entry, true);
        if (entry.poll) clearTimeout(entry.poll);
      },
    };
  }

  return {
    market,
    account,
    /** Reads every open entry of an account now (after an own order or cancel). */
    refreshAccount(accountId: string) {
      for (const a of accounts.values()) if (a.channel.account_id === accountId) void a.run();
    },
    /** Keys with their reference counts (diagnostics, the provider debug widget). */
    stats: () => [...entries.values()].map((e) => ({ key: e.key, refs: e.refs, topic: e.topic, status: e.get.status(), provider: e.get.provider() })),
    start() {
      offs.push(
        stream.on('hello', onHello),
        stream.on('hello', () => unfollowAll(false)),
        stream.on('authenticated', followAll),
        stream.onRenewed(onRenewed),
        stream.on('subscribed', onMessage),
        stream.on('book_snapshot', onMessage),
        stream.on('book_delta', onMessage),
        stream.on('trades', onMessage),
        stream.on('candles', onMessage),
        stream.on('footprint', onMessage),
        stream.on('ticker', onMessage),
        stream.on('orders', onMessage),
        stream.on('status', onMessage),
        stream.on('error', onMessage),
      );
      // The stream has no close message: watch its state from its own retries.
      const watch = setInterval(() => {
        if (!streamUp()) unfollowAll(false);
        if (!streamUp() && entries.size && !polling) onStreamDown();
      }, 500);
      offs.push(() => clearInterval(watch));
    },
    /** The fetch method or the provider changed (settings): open entries move, their data stays on screen. */
    refresh() {
      if (!streamWanted()) {
        unfollowAll(true);
        for (const e of entries.values()) leaveStream(e);
        startPollingAll(false);
        return;
      }
      // Down: the entries subscribe when it is back; polling is a fallback until then.
      if (!streamUp()) {
        for (const e of entries.values()) e.set.isFallback(polling);
        return;
      }
      polling = false;
      for (const a of accounts.values()) followOrders(a);
      for (const e of entries.values()) {
        e.refusedBy = null;
        if (e.asked && e.asked.provider === providerFor(e)) continue;
        stopPoll(e);
        leaveStream(e);
        e.set.status('connecting');
        subscribeOnStream(e);
      }
    },
    stop() {
      for (const off of offs.splice(0)) off();
      for (const e of entries.values()) stopPoll(e);
      for (const a of accounts.values()) if (a.poll) clearTimeout(a.poll);
      for (const read of fillReads.values()) if (read.timer) clearTimeout(read.timer);
    },
  };
}
