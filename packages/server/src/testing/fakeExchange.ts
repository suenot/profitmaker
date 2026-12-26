/**
 * Binance US without Binance US, for the contract tests: preloaded into the
 * server or its exchange process, it answers in place of the exchange. Everything
 * around it is real: ccxt, the cache of its instances, the adapter.
 *
 * Binance is made up too, but only for its account data: the Rust server reads
 * the rest of it without ccxt.
 */
import ccxt from 'ccxt';
import type { Exchange } from 'ccxt';

type Params = Record<string, unknown>;

const AT = 1_790_000_000_000;
const PRICE = 50_000;
/** Orders of this size get no answer; the first one is taken all the same. So is a transfer. */
const ANSWER_LOST = 2;
const NEVER_ARRIVED = 3;

const orders = new Map<string, ReturnType<Exchange['safeOrder']>>();

const trade = (exchange: Exchange, id: number) =>
  exchange.safeTrade({ id: String(id), symbol: 'BTC/USDT', timestamp: AT + id, datetime: exchange.iso8601(AT + id), price: PRICE + id, amount: 0.5, side: 'buy' });

const market = (exchange: Exchange, base: string) =>
  exchange.safeMarketStructure({
    id: `${base}USDT`,
    symbol: `${base}/USDT`,
    base,
    quote: 'USDT',
    baseId: base,
    quoteId: 'USDT',
    type: 'spot',
    spot: true,
    margin: false,
    swap: false,
    future: false,
    option: false,
    contract: false,
    active: true,
    precision: { amount: 0.0001, price: 0.01 },
    limits: { amount: { min: 0.001 }, price: {}, cost: { min: 10 }, leverage: {} },
    info: {},
  });

const answers = {
  async fetchCurrencies() {
    return {};
  },
  async fetchMarkets(this: Exchange) {
    return ['BTC', 'DOWN', 'BUSY'].map((base) => market(this, base));
  },
  async fetchTicker(this: Exchange, symbol: string) {
    this.market(symbol);
    if (symbol === 'DOWN/USDT') throw new ccxt.ExchangeNotAvailable('binanceus is down');
    if (symbol === 'BUSY/USDT') throw new ccxt.RateLimitExceeded('binanceus: too many requests');
    return this.safeTicker({ symbol, timestamp: AT, datetime: this.iso8601(AT), last: PRICE, close: PRICE, bid: PRICE - 1, ask: PRICE + 1, open: PRICE - 100 });
  },
  async fetchOrderBook(this: Exchange, symbol: string) {
    return { symbol, timestamp: AT, datetime: this.iso8601(AT), nonce: undefined, bids: [[PRICE - 1, 1], [PRICE - 2, 2]], asks: [[PRICE + 1, 1], [PRICE + 2, 2]] };
  },
  async fetchTrades(this: Exchange) {
    return [trade(this, 1), trade(this, 2)];
  },
  async fetchOHLCV() {
    return [[AT, PRICE, PRICE + 10, PRICE - 10, PRICE + 5, 3]];
  },
  async fetchBalance(this: Exchange) {
    if (this.apiKey === 'refused') throw new ccxt.AuthenticationError('binanceus: Invalid key');
    return this.safeBalance({ BTC: { free: 1, used: 0 }, USDT: { free: 900, used: 100 }, info: {} });
  },
  async fetchOpenOrders() {
    return [...orders.values()];
  },
  async createOrder(this: Exchange, symbol: string, type: string, side: string, amount: number, price?: number, params: Params = {}) {
    if (amount > 100) throw new ccxt.InsufficientFunds('binanceus: You have only 900 USDT available');
    const lost = () => new ccxt.RequestTimeout('binanceus: no answer');
    if (amount === NEVER_ARRIVED) throw lost();
    const id = String(orders.size + 1);
    const clientOrderId = params.clientOrderId as string | undefined;
    const order = this.safeOrder({ id, clientOrderId, symbol, type, side, amount, price, filled: 0, status: 'open', timestamp: Date.now(), datetime: this.iso8601(Date.now()), info: {} });
    orders.set(id, order);
    if (amount === ANSWER_LOST) throw lost();
    return order;
  },
  async cancelOrder(id: string) {
    const order = orders.get(id);
    if (!order) throw new ccxt.OrderNotFound('binanceus: Order not found');
    orders.delete(id);
    return { ...order, status: 'canceled' };
  },
};

const free = new Map([['spot', 1000], ['funding', 0]]);

const accountData = {
  fetchCurrencies: answers.fetchCurrencies,
  async fetchMarkets(this: Exchange) {
    const swap = { id: 'BTCUSDT', symbol: 'BTC/USDT:USDT', settle: 'USDT', settleId: 'USDT', type: 'swap', spot: false, swap: true, contract: true, linear: true, inverse: false, contractSize: 1 };
    return [market(this, 'BTC'), { ...market(this, 'BTC'), ...swap }];
  },
  async fetchBalance(this: Exchange, params: Params = {}) {
    return this.safeBalance({ USDT: { free: free.get(String(params.type)) ?? 0, used: 0 }, info: {} });
  },
  async fetchLedger(this: Exchange) {
    return [{ id: '7', type: 'fee', direction: 'out', currency: 'USDT', amount: 1.5, before: 1001.5, after: 1000, status: 'ok', timestamp: AT, datetime: this.iso8601(AT), info: {} }];
  },
  /** Of a contract without a position. */
  async fetchLeverages() {
    return { 'BTC/USDT:USDT': { symbol: 'BTC/USDT:USDT', marginMode: 'cross', longLeverage: 20, shortLeverage: 20, info: {} } };
  },
  async transfer(this: Exchange, currency: string, amount: number, fromAccount: string, toAccount: string) {
    free.set(fromAccount, (free.get(fromAccount) ?? 0) - amount);
    free.set(toAccount, (free.get(toAccount) ?? 0) + amount);
    if (amount === ANSWER_LOST) throw new ccxt.RequestTimeout('binance: no answer');
    return { id: '1', status: 'ok', currency, amount, fromAccount, toAccount, timestamp: AT, datetime: this.iso8601(AT), info: {} };
  },
};

const pushed = {
  async watchTrades(this: Exchange) {
    await this.sleep(50);
    const id = this.safeInteger(this.options, 'lastTrade', 10) + 1;
    this.options.lastTrade = id;
    return [trade(this, id)];
  },
  async watchOrderBook(this: Exchange, symbol: string) {
    await this.sleep(50);
    return { symbol, timestamp: AT, datetime: this.iso8601(AT), nonce: undefined, bids: [[PRICE - 1, 1]], asks: [[PRICE + 1, 1]] };
  },
  /** Not pushed, so the server has to poll it. */
  async watchTicker(this: Exchange, symbol: string) {
    throw new ccxt.NotSupported(`binanceus pushes no ticker of ${symbol}`);
  },
};

Object.assign(ccxt.binanceus.prototype, answers);
Object.assign(ccxt.pro.binanceus.prototype, answers, pushed);
Object.assign(ccxt.binance.prototype, accountData);
// An exchange ccxt has no live streams of.
Object.assign(ccxt.bitbank.prototype, answers);
