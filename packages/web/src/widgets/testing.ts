// Test helpers for widget bodies: a DataClient that serves set data, and a WidgetEnv around one widget.
import { createSignal } from 'solid-js';
import type { Balances, BookLevel, Candle, Group, MyTrade, Order, Position, Ticker, Trade, Widget } from '@profitmaker/types/contract';
import type { AccountHandle, AccountKey, DataClient, MarketHandle, MarketKey } from '../data/client';
import type { FootprintView } from '../data/structures';
import type { TradeGap } from '../data/tape';
import type { Portfolio } from '../portfolio/service';
import type { TzValue } from '../lib/tz';
import { createDeals, type Deals } from '../state/deals';
import { createConnection } from '../state/connection';
import { createPicks, type Picks } from '../state/picks';
import type { SystemEnv } from './env';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { createHotkeys } from '../state/hotkeys';
import { createPrefs, type Prefs } from '../state/prefs';
import type { Bus } from '../sync/bus';
import type { WidgetEnv } from './env';
import { DEFAULT_LOOK } from './look';

const T = 1 as never;
export const tick = () => new Promise((r) => setTimeout(r, 0));

export function fakeData() {
  const [version, setVersion] = createSignal(0);
  let book: { bids: BookLevel[]; asks: BookLevel[] } | null = null;
  let trades: Trade[] = [];
  let tradeGaps: TradeGap[] = [];
  let candles: Candle[] = [];
  let historyPending = false;
  let historyError: { code: string; message: string } | null = null;
  let footprint: FootprintView | null = null;
  let error: { code: string; message: string } | null = null;
  let earlierCalls = 0;
  let orders: Order[] = [];
  // Null until a test sets them, like an account entry before its first read.
  let positions: Position[] | null = null;
  let myTrades: MyTrade[] | null = null;
  let ticker: Ticker | null = null;
  let balances: Balances | null = null;
  let balancesFor: ((k: AccountKey) => Balances | null) | null = null;
  // Positions read now, fills read after them: a coherent pair unless a test says otherwise.
  const now = Date.now() * 1000;
  let spans: Partial<Record<AccountKey['type'], { sent: number; read: number }>> = { positions: { sent: now, read: now + 1000 }, myTrades: { sent: now + 10_000_000, read: now + 10_001_000 } };
  const accountKeys: AccountKey[] = [];
  const refreshed: string[] = [];
  const keys: MarketKey[] = [];
  const released: string[] = [];
  const data = {
    market(k: MarketKey): MarketHandle {
      keys.push(k);
      const key = [k.exchange, k.market, k.symbol, k.type, ...(k.timeframe ? [k.timeframe] : [])].join(':');
      return {
        key,
        version,
        status: () => (version(), error ? 'error' : 'live'),
        provider: () => 'demo',
        transport: () => 'push',
        isFallback: () => false,
        error: () => (version(), error),
        ticker: () => (version(), ticker),
        book: () => (version(), book ? { ...book, ts_us: 1, ts_precision: 'ms' } : null),
        bookRaw: () => book ?? { bids: [], asks: [] },
        trades: () => (version(), trades),
        tradeGaps: () => (version(), tradeGaps),
        tradePrecision: () => 'ms',
        candles: () => (version(), candles),
        historyPending: () => (version(), historyPending),
        historyError: () => (version(), historyError),
        footprint: () => (version(), footprint),
        loadEarlier: () => {
          earlierCalls++;
          return Promise.resolve(0);
        },
        release: () => void released.push(key),
      } as MarketHandle;
    },
    account(k: AccountKey): AccountHandle {
      accountKeys.push(k);
      const key = ['account', k.account_id, k.exchange, k.market ?? '', k.type, k.wallet ?? '', k.symbol ?? ''].join(':');
      return {
        key,
        version,
        status: () => 'polling',
        error: () => null,
        balances: () => (version(), balancesFor ? balancesFor(k) : balances),
        orders: () => (version(), { account_id: k.account_id, orders }),
        positions: () => (version(), positions && { account_id: k.account_id, positions }),
        myTrades: () => (version(), myTrades && { account_id: k.account_id, trades: myTrades }),
        readSpan: () => (version(), spans[k.type] ?? { sent: now, read: now + 1000 }),
        refresh: () => void refreshed.push(key),
        release: () => void released.push(key),
      } as unknown as AccountHandle;
    },
    refreshAccount: (accountId: string) => void refreshed.push(accountId),
  } as unknown as DataClient;
  return {
    data,
    keys,
    accountKeys,
    refreshed,
    released,
    setOrders(o: Order[]) {
      orders = o;
      setVersion((v) => v + 1);
    },
    setPositions(p: Position[]) {
      positions = p;
      setVersion((v) => v + 1);
    },
    setMyTrades(t: MyTrade[]) {
      myTrades = t;
      setVersion((v) => v + 1);
    },
    setReadSpans(s: Partial<Record<AccountKey['type'], { sent: number; read: number }>>) {
      spans = { ...spans, ...s };
      setVersion((v) => v + 1);
    },
    setTicker(t: Partial<Ticker> | null) {
      ticker = t ? ({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', ts_us: now, ts_precision: 'ms', bid: null, ask: null, last: null, ...t } as Ticker) : null;
      setVersion((v) => v + 1);
    },
    setBalances(list: { currency: string; free: number | null; borrowed?: number | null; interest?: number | null }[] | null) {
      balancesFor = null;
      balances = list ? ({ account_id: 'a1', exchange: 'binance', wallet: null, ts_us: now, ts_precision: 'ms', balances: list.map((b) => ({ ...b, used: 0, total: b.free })) } as Balances) : null;
      setVersion((v) => v + 1);
    },
    setBalancesByKey(resolver: ((k: AccountKey) => Balances | null) | null) {
      balancesFor = resolver;
      setVersion((v) => v + 1);
    },
    setBook(b: { bids: BookLevel[]; asks: BookLevel[] }) {
      book = b;
      setVersion((v) => v + 1);
    },
    /** The prints of the tape, and where prints may be missing between them. */
    setTrades(t: Trade[], gaps: TradeGap[] = []) {
      trades = t;
      tradeGaps = gaps;
      setVersion((v) => v + 1);
    },
    /** The candles of every handle; pending: the history they belong to has no answer yet. */
    setCandles(c: Candle[], pending = false) {
      candles = c;
      historyPending = pending;
      setVersion((v) => v + 1);
    },
    /** The history of candles is refused, as to a guest; null once it is given. */
    setHistoryError(e: { code: string; message: string } | null) {
      historyError = e;
      setVersion((v) => v + 1);
    },
    setFootprint(f: FootprintView | null) {
      footprint = f;
      setVersion((v) => v + 1);
    },
    /** Market data is refused for good, as by a server that does not carry it. */
    setError(e: { code: string; message: string } | null) {
      error = e;
      setVersion((v) => v + 1);
    },
    earlierCalls: () => earlierCalls,
  };
}

const group: Group = {
  id: 'gT', name: 'Transparent', color: 'transparent', trading_pair: 'BTC/USDT', account: null, exchange: 'binance', market: 'spot', description: null, created_ts_us: T, updated_ts_us: T,
};

export function envFor(
  type: string,
  config: Record<string, unknown>,
  data: DataClient,
  opts: { instrument?: boolean; bus?: Partial<Bus>; tz?: string; group?: Partial<Group>; portfolio?: Portfolio; deals?: Deals; system?: SystemEnv; picks?: Picks; prefs?: Prefs } = {},
) {
  const [cfg, setCfg] = createSignal(config);
  const writes: Record<string, unknown>[] = [];
  const notices: { type: string; title: string; message?: string }[] = [];
  const g: Group = { ...group, ...opts.group };
  const widget = (): Widget => ({
    id: 'w1', dashboard_id: 'd1', type, default_title: type, user_title: null,
    position: { x: 0, y: 0, width: 500, height: 600, z_index: 1 }, pre_collapse_position: null, config: cfg(),
    group_id: 'gT', show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T,
  });
  const prefs = opts.prefs ?? createPrefs(createDocHost({ backend: memoryBackend() }));
  if (opts.tz) prefs.set('tz', opts.tz as TzValue);
  const env: WidgetEnv = {
    widget,
    group: () => g,
    instrument: () => (opts.instrument === false ? null : { exchange: g.exchange ?? 'binance', market: (g.market ?? 'spot') as never, symbol: g.trading_pair ?? 'BTC/USDT' }),
    look: () => DEFAULT_LOOK,
    data,
    // A widget reads the trading rules by itself; a test that needs an answer passes its own query.
    bus: { query: () => Promise.reject(new Error('this test answers no queries')), accounts: () => [], conditionals: () => [], registerChart: () => () => undefined, ...opts.bus } as Bus,
    prefs,
    setConfig: (patch) => {
      writes.push(patch);
      setCfg((c) => ({ ...c, ...patch }));
    },
    hotkeys: createHotkeys(createDocHost({ backend: memoryBackend() })),
    notify: (n) => void notices.push(n),
    portfolio: opts.portfolio ?? emptyPortfolio(),
    deals: opts.deals ?? createDeals(createDocHost({ backend: memoryBackend() })),
    picks: opts.picks ?? createPicks(),
    system: opts.system ?? {
      connection: createConnection(createDocHost({ backend: memoryBackend() })),
      stream: { state: () => 'open', failures: () => 0, connectionId: () => 'c1', reconnect: () => undefined },
      runtime: () => null,
      target: { baseUrl: () => 'http://localhost:3001', token: () => undefined },
      settings: { builtinOff: () => [], modulesOff: () => [], set: () => undefined },
      modules: { errors: () => ({}), loaded: () => [], reload: async () => undefined },
      accounts: { manageable: () => false, open: () => undefined },
    },
  };
  return { env, writes, notices };
}

/** A portfolio with no accounts, for widgets that do not use it. */
export function emptyPortfolio(): Portfolio {
  const none = { total: 0, loading: false, stale: false, unpriced: 0, failed: 0 };
  return {
    signedIn: () => false,
    owner: () => null,
    accounts: () => [],
    failures: () => [],
    complete: () => false,
    readyAt: () => false,
    refresh: async () => undefined,
    refreshing: () => false,
    rows: () => [],
    total: () => none,
    missing: () => [],
    holdings: () => [],
    prices: { want: () => undefined, valueOf: () => ({ loading: true }), price: () => undefined },
  } as unknown as Portfolio;
}
