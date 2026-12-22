import { z } from 'zod';
import {
  asTsUs,
  exchangeIdSchema,
  nowUs,
  symbolSchema,
  type Candles,
  type ProviderCapabilities,
  type Timeframe,
} from '@profitmaker/types/contract';
import { ContractError } from '../errors';
import type { CandlesRequest, InstrumentRequest, MarketProvider, StreamRequest, StreamUpdate } from '../provider';
import { BookAssembler } from './book';
import { CandleBuilder } from './candles';
import { Feed, FEED_TIMING, type FeedEvent, type FeedSink, type FeedTiming } from './feed';
import { StreamLink, type Connect } from './link';
import { Mailbox } from './mailbox';
import { precisionOf, type Channel, type WireKind, type WireMessage } from './wire';

/** How each venue Stream carries writes a spot pair. */
const NATIVE_SYMBOL: Record<string, (base: string, quote: string) => string> = {
  bybit: (base, quote) => `${base}${quote}`,
  gate: (base, quote) => `${base}_${quote}`,
};

const instrumentsSchema = z
  .object({
    exchange: exchangeIdSchema,
    market: z.literal('spot'),
    symbols: z.array(symbolSchema.regex(/^[^/:]+\/[^/:]+$/, 'a spot pair such as BTC/USDT')).min(1),
    /** Stream's name of the exchange, when it differs from the terminal's. */
    venue: z.string().optional(),
  })
  .refine((i) => (i.venue ?? i.exchange) in NATIVE_SYMBOL, {
    path: ['exchange'],
    message: `Stream carries ${Object.keys(NATIVE_SYMBOL).join(', ')}; name the venue when the exchange id differs`,
  });

/** A Stream broker among the remote providers (`"kind": "stream"`). */
export const streamProviderConfigSchema = z.object({
  kind: z.literal('stream'),
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'lowercase letters, digits, - and _'),
  display_name: z.string().min(1).optional(),
  /** tls:// for a broker on the internet: the key goes over this connection. */
  url: z.string().regex(/^(tls|nats):\/\/[^/\s@]+$/, 'tls://host:port'),
  /** File holding the customer key; read once at start, never logged. */
  token_file: z.string().min(1).optional(),
  priority: z.number().int().default(50),
  timeout_ms: z.number().int().positive().max(60_000).default(10_000),
  /** Stream has no list of its markets to ask for, so the owner names them. */
  instruments: z.array(instrumentsSchema).min(1),
});
export type StreamProviderConfig = z.output<typeof streamProviderConfigSchema>;

export interface StreamProviderDeps {
  /** The exchange's own candles from another provider: Stream carries trades, not candles. */
  candles(req: CandlesRequest): Promise<Candles>;
  connect?: Connect;
  timing?: Partial<StreamTiming>;
  log?: (line: string) => void;
}

export interface StreamTiming extends FeedTiming {
  lingerMs: number;
  /** When a candle has closed, how long until the exchange's own version of it is read. */
  settleMs: number;
  /** Pause before asking for candles again after a failure. */
  historyRetryMs: number;
}

const TIMING: StreamTiming = { ...FEED_TIMING, lingerMs: 30_000, settleMs: 3_000, historyRetryMs: 15_000 };
/** Candles read each time: the open one and the last closed ones. */
const HISTORY = 3;
/** Replays start a little before the last trade seen; the hub drops the ones it had. */
const REPLAY_OVERLAP_US = 1_000_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Live trades, order books and candles from Stream
 * (https://stream.marketmaker.cc), over one NATS connection. It only streams:
 * history and one-off requests are other providers' work.
 */
export function createStreamProvider(config: StreamProviderConfig, token: string | undefined, deps: StreamProviderDeps): MarketProvider {
  const timing: StreamTiming = { ...TIMING, ...deps.timing };
  const link = new StreamLink({
    id: config.id,
    url: config.url,
    timeoutMs: config.timeout_ms,
    lingerMs: timing.lingerMs,
    ...(token ? { token } : {}),
    ...(deps.connect ? { connect: deps.connect } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });

  const channels = new Map<string, Channel>();
  for (const { exchange, market, symbols, venue = exchange } of config.instruments) {
    for (const symbol of symbols) {
      const [base, quote] = symbol.split('/') as [string, string];
      channels.set(`${exchange}:${market}:${symbol}`, { venue, market, symbol: NATIVE_SYMBOL[venue]!(base, quote) });
    }
  }
  const exchanges = [...new Set(config.instruments.map((i) => i.exchange))].sort();
  const live = { fetch: false, stream: 'push' } as const;
  const capabilities: ProviderCapabilities = {
    exchanges,
    markets: ['spot'],
    data: { orderbook: live, trades: live, candles: live },
    trading: false,
  };
  const streamsOnly = async (): Promise<never> => {
    throw ContractError.of('NOT_SUPPORTED', `${config.id} streams live data and answers no requests`, { provider: config.id });
  };

  return {
    id: config.id,
    displayName: config.display_name ?? config.id,
    kind: 'remote',
    priority: config.priority,
    capabilities: () => capabilities,
    exchanges: async () => exchanges,
    symbols: async (exchange) => config.instruments.filter((i) => i.exchange === exchange).flatMap((i) => i.symbols),
    marketInfo: streamsOnly,
    ticker: streamsOnly,
    orderBook: streamsOnly,
    trades: streamsOnly,
    candles: streamsOnly,

    async *stream(req, signal) {
      const channel = channels.get(`${req.exchange}:${req.market}:${req.symbol}`);
      if (!channel) {
        throw ContractError.of('BAD_SYMBOL', `${config.id} does not carry ${req.symbol} on ${req.exchange} ${req.market}`, { provider: config.id });
      }
      // The feed and the timers stop with the reader, however it leaves.
      const own = new AbortController();
      const stop = AbortSignal.any([signal, own.signal]);
      const feed: OpenFeed = (kinds, sink) => new Feed(link, channel, kinds, sink, timing);
      try {
        if (req.type === 'trades') yield* streamTrades(req, feed, stop);
        else if (req.type === 'orderbook') yield* streamBook(req, feed, stop);
        else if (req.type === 'candles') yield* streamCandles({ ...req, timeframe: req.timeframe! }, feed, deps.candles, timing, stop);
        else await streamsOnly();
      } finally {
        own.abort();
      }
    },
  };
}

type OpenFeed = (kinds: WireKind[], sink: FeedSink) => Feed;

const instrumentOf = ({ exchange, market, symbol }: InstrumentRequest) => ({ exchange, market, symbol });

async function* streamTrades(req: StreamRequest, open: OpenFeed, signal: AbortSignal): AsyncGenerator<StreamUpdate> {
  const inbox = new Mailbox<FeedEvent>();
  const feed = open(['trade'], inbox);
  feed.start(signal);
  let lastSeenUs = 0;
  for (;;) {
    const events = await inbox.take(signal);
    if (events.length === 0) return;
    const messages: WireMessage<'trade'>[] = [];
    let synced = false;
    let missed = false;
    for (const event of events) {
      if (event.type === 'synced') {
        synced = true;
        missed ||= event.again;
      } else if (event.type === 'missed') missed = true;
      else if (event.message.kind === 'trade') messages.push(event.message);
    }
    // The last trade before the hole, not the one that showed it.
    if (missed && lastSeenUs > 0) feed.replay(lastSeenUs - REPLAY_OVERLAP_US);
    for (const m of messages) lastSeenUs = Math.max(lastSeenUs, m.observed_at_us);
    // An empty update still says that the stream works: a quiet market may not trade for minutes.
    if (messages.length === 0 && !synced) continue;
    yield {
      type: 'trades',
      data: {
        ...instrumentOf(req),
        ts_precision: precisionOf(messages.map((m) => m.ts_us)),
        trades: messages.map(({ ts_us, data }) => ({
          id: data.trade_id,
          ts_us,
          price: data.price,
          amount: data.qty,
          side: data.side === 'sell' ? 'sell' : 'buy',
        })),
      },
    };
  }
}

async function* streamBook(req: StreamRequest, open: OpenFeed, signal: AbortSignal): AsyncGenerator<StreamUpdate> {
  const inbox = new Mailbox<FeedEvent>();
  const feed = open(['book'], inbox);
  feed.start(signal);
  const book = new BookAssembler();
  let ts = asTsUs(0);
  for (;;) {
    const events = await inbox.take(signal);
    if (events.length === 0) return;
    let changed = false;
    for (const event of events) {
      if (event.type === 'missed') continue;
      const message = event.type === 'synced' ? event.book : event.message;
      if (message.kind !== 'book') continue;
      const result = book.apply(message);
      if (result === 'gap') feed.resync();
      if (result !== 'changed') continue;
      changed = true;
      ts = message.ts_us;
    }
    // Between a gap and the next snapshot the reader keeps the last whole book.
    if (!changed || !book.ready) continue;
    yield { type: 'orderbook', data: { ...instrumentOf(req), ts_us: ts, ts_precision: precisionOf([ts]), ...book.levels() } };
  }
}

/** The exchange's candles came, or could not be read. */
type HistoryEvent = { type: 'history'; askedUs: number; candles: Candles['candles'] } | { type: 'no-history'; error: unknown };

async function* streamCandles(
  req: StreamRequest & { timeframe: Timeframe },
  open: OpenFeed,
  read: StreamProviderDeps['candles'],
  timing: StreamTiming,
  signal: AbortSignal,
): AsyncGenerator<StreamUpdate> {
  const inbox = new Mailbox<FeedEvent | HistoryEvent>();
  open(['trade', 'status'], inbox).start(signal);
  const builder = new CandleBuilder(req.timeframe);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let readAgain = false;
  let known = false;

  const ask = () => {
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    const askedUs = nowUs();
    read({ ...instrumentOf(req), timeframe: req.timeframe, limit: HISTORY }).then(
      ({ candles }) => inbox.push({ type: 'history', askedUs, candles }),
      (error: unknown) => inbox.push({ type: 'no-history', error }),
    );
  };
  const askIn = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(ask, Math.min(Math.max(ms, 0), MAX_TIMER_MS));
  };
  /** By the clock, not by trades: a candle also closes in a market that stands still. */
  const askAfterClose = (atMostMs = Number.POSITIVE_INFINITY) => {
    const closesAt = builder.closesAt;
    askIn(Math.min(atMostMs, closesAt === null ? timing.historyRetryMs : closesAt / 1000 + timing.settleMs - Date.now()));
  };

  try {
    for (;;) {
      const events = await inbox.take(signal);
      if (events.length === 0) return;
      const changed = new Map<number, Candles['candles'][number]>();
      for (const event of events) {
        switch (event.type) {
          case 'message':
            if (event.message.kind === 'trade') {
              const { ts_us, data } = event.message;
              for (const c of builder.trades([{ ts_us, price: data.price, amount: data.qty }])) changed.set(c.ts_us, c);
              break;
            }
            // The edge lost its exchange for a while.
            builder.missedUntil(nowUs());
            ask();
            break;
          case 'synced':
          case 'missed':
            builder.missedUntil(nowUs());
            ask();
            break;
          case 'history':
          case 'no-history':
            reading = false;
            if (event.type === 'history') {
              known = true;
              for (const c of builder.history(event.candles, event.askedUs)) changed.set(c.ts_us, c);
              askAfterClose();
            } else {
              if (!known) throw event.error;
              // Trades carry the candle on; its last word comes with the next read.
              askAfterClose(timing.historyRetryMs);
            }
            if (readAgain) {
              readAgain = false;
              ask();
            }
        }
      }
      if (changed.size === 0) continue;
      const candles = [...changed.values()].sort((a, b) => a.ts_us - b.ts_us);
      yield { type: 'candles', data: { ...instrumentOf(req), timeframe: req.timeframe, ts_precision: 'ms', candles } };
    }
  } finally {
    clearTimeout(timer);
  }
}
