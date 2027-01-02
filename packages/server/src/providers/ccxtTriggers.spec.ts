import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { describe, expect, it, vi } from 'vitest';

/**
 * Trigger orders and attached exits as the exchange receives them (#315).
 * The real ccxt classes run here, only their transport is replaced: a test
 * reads the request that would have left, nothing reaches an exchange.
 */

const ccxtInstance = { current: null as any };
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance: async () => ccxtInstance.current }));

const { ccxtProviderFactory } = await import('./ccxtProvider');

const MARKETS: Record<string, any[]> = JSON.parse(readFileSync(new URL('../testing/ccxtMarkets.json', import.meta.url), 'utf8'));
const CURRENCIES = Object.fromEntries(['BTC', 'USDT', 'USD', 'USDC'].map((code) => [code, { id: code, code, precision: 1e-8 }]));
/** Invented keys: they only have to be long enough to sign with. */
const KEYS = {
  apiKey: 'test',
  secret: 'dGVzdA==',
  password: 'test',
  uid: '1',
  walletAddress: '0x' + '1'.repeat(40),
  privateKey: '0x' + '2'.repeat(64),
};
/** Classic accounts, so that ccxt does not ask for the account mode first. */
const CLASSIC = {
  enableUnifiedMargin: false,
  enableUnifiedAccount: true,
  unifiedMarginStatus: 6,
  uta: false,
  unifiedAccount: false,
  isUnifiedAccount: true,
  builderFee: false,
  refSet: true,
};

interface Sent {
  method: string;
  path: string;
  body: Record<string, any>;
}
type Reply = (path: string, body: Record<string, any>) => unknown;
/** What a venue answers to the questions ccxt asks before an order. */
const beforeOrder: Reply = (path) => {
  if (path === '/v1/account/accounts') return { status: 'ok', data: [{ id: 77, type: 'spot', subtype: '', state: 'working' }] };
  return {};
};
const refusal = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function exchange(id: string, { options = {}, reply = beforeOrder, markets = id }: { options?: object; reply?: Reply; markets?: string } = {}) {
  const ex = new (ccxt as any)[id]({ ...KEYS, enableRateLimit: false, options: { ...CLASSIC, ...options } });
  ex.setMarkets(structuredClone(MARKETS[markets]), structuredClone(CURRENCIES));
  const sent: Sent[] = [];
  ex.AbortError ??= class extends Error {};
  ex.FetchError ??= class extends Error {};
  ex.fetchImplementationLoading = Promise.resolve();
  ex.fetchImplementation = async (address: string, init: { method: string; body?: string }) => {
    const url = new URL(address);
    const body: Record<string, any> = Object.fromEntries(url.searchParams);
    if (init.body?.startsWith('{') || init.body?.startsWith('[')) Object.assign(body, [JSON.parse(init.body)].flat()[0]);
    else if (init.body) Object.assign(body, Object.fromEntries(new URLSearchParams(init.body)));
    sent.push({ method: init.method, path: url.pathname, body });
    const answer = reply(url.pathname, body);
    return answer instanceof Response ? answer : new Response(JSON.stringify(answer), { status: 200 });
  };
  ccxtInstance.current = ex;
  return { ex, sent };
}

const provider = () => ccxtProviderFactory.create({ exchange: 'test' } as any);
const trading = async () => (await provider()).trading!;

const SPOT = 'BTC/USDT';
const LINEAR = 'BTC/USDT:USDT';
const INVERSE = 'BTC/USD:BTC';
const DATED = 'BTC/USDT:USDT-270101';

type Side = 'buy' | 'sell';
type When = 'above' | 'below';
const ORDERS: { side: Side; when: When }[] = [
  { side: 'buy', when: 'above' },
  { side: 'buy', when: 'below' },
  { side: 'sell', when: 'below' },
  { side: 'sell', when: 'above' },
];
const amountOf = (id: string, symbol: string) => (!symbol.includes(':') || (['binance', 'bybit', 'hyperliquid'].includes(id) && !symbol.endsWith('BTC')) ? 0.01 : 100);

interface Asked {
  id: string;
  symbol: string;
  type?: 'market' | 'limit';
  side?: Side;
  when?: When;
  /** Attached exits. */
  exits?: boolean;
  params?: Record<string, unknown>;
  options?: object;
  reply?: Reply;
  markets?: string;
}

/** Places the order the way the adapter does; answers what was sent and what came back. */
async function place({ id, symbol, type = 'market', side = 'buy', when, exits, params = {}, ...rest }: Asked) {
  const { sent } = exchange(id, rest);
  const asked = { ...params };
  let price = type === 'limit' ? 100_000 : undefined;
  if (when) {
    asked[(side === 'buy') === (when === 'above') ? 'stopLossPrice' : 'takeProfitPrice'] = when === 'above' ? 110_000 : 90_000;
    if (type === 'limit') price = when === 'above' ? 111_000 : 91_000;
  }
  if (exits) {
    asked.takeProfit = { triggerPrice: side === 'buy' ? 120_000 : 80_000 };
    asked.stopLoss = { triggerPrice: side === 'buy' ? 80_000 : 120_000 };
  }
  const error = await (await trading()).createOrder(symbol, type, side, amountOf(id, symbol), price, asked).then(
    () => undefined,
    (e: any) => e,
  );
  const orders = sent.filter((r) => r.method === 'POST' && /order|exchange/i.test(r.path) && !/^approve|^setRef/.test(r.body.action?.type ?? ''));
  return { sent, orders, last: orders.at(-1)!, error };
}

const refused = async (asked: Asked) => {
  const { orders, error } = await place(asked);
  expect(orders).toEqual([]);
  expect(error?.body).toMatchObject({ code: 'NOT_SUPPORTED', message: expect.stringContaining('conditional.create') });
};

/** The side of the trigger price an order fires on, read from the exchange's own fields. */
const FIRES: [id: string, symbol: string, when: (body: Record<string, any>) => unknown][] = [
  ...[SPOT, LINEAR, INVERSE].map((s): (typeof FIRES)[number] => ['binance', s, (b) => (b.type.startsWith('STOP') === (b.side === 'BUY') ? 'above' : 'below')]),
  ...[LINEAR, INVERSE, DATED].map((s): (typeof FIRES)[number] => ['bybit', s, (b) => ({ 1: 'above', 2: 'below' })[b.triggerDirection as 1]]),
  ['gate', SPOT, (b) => ({ '>=': 'above', '<=': 'below' })[b.trigger.rule as '>=']],
  ...[LINEAR, INVERSE].map((s): (typeof FIRES)[number] => ['gate', s, (b) => ({ 1: 'above', 2: 'below' })[b.trigger.rule as 1]]),
  ['kucoin', SPOT, (b) => ({ entry: 'above', loss: 'below' })[b.stop as 'entry']],
  ...[LINEAR, INVERSE].map((s): (typeof FIRES)[number] => ['kucoin', s, (b) => ({ up: 'above', down: 'below' })[b.stop as 'up']]),
  ['htx', SPOT, (b) => ({ gte: 'above', lte: 'below' })[b.operator as 'gte']],
  ['htx', INVERSE, (b) => ({ ge: 'above', le: 'below' })[b.trigger_type as 'ge']],
  ...[LINEAR, INVERSE].map((s): (typeof FIRES)[number] => ['bingx', s, (b) => (b.type.startsWith('STOP') === (b.side === 'BUY') ? 'above' : 'below')]),
];

describe('a trigger order', () => {
  // A limit order: Gate and HTX spot take no market buy or no market trigger.
  it.each(FIRES)('%s %s fires on the asked side of its price', async (id, symbol, when) => {
    for (const o of ORDERS) {
      const { last } = await place({ id, symbol, type: 'limit', ...o, params: id === 'htx' && symbol === INVERSE ? { offset: 'open' } : {} });
      expect({ ...o, fires: when(last.body) }).toEqual({ ...o, fires: o.when });
    }
  });

  it('opens a position: it is not turned into an order that only closes one', async () => {
    for (const id of ['binance', 'bybit', 'okx', 'bitget', 'gate', 'kucoin', 'bingx']) {
      for (const o of ORDERS) {
        const { last } = await place({ id, symbol: LINEAR, ...o });
        const text = JSON.stringify(last.body);
        expect(text, `${id} ${o.side} ${o.when}`).not.toMatch(/reduce_?only|"ordType":"conditional"|pos_loss|pos_profit|close/i);
      }
    }
  });

  it('only closes a position when asked to', async () => {
    const reduce = (id: string) => place({ id, symbol: LINEAR, side: 'sell', when: 'below', params: { reduceOnly: true } });
    expect((await reduce('binance')).last.body.reduceOnly).toBe('true');
    expect((await reduce('bybit')).last.body.reduceOnly).toBe(true);
    expect((await reduce('okx')).last.body.reduceOnly).toBe(true);
    expect((await reduce('bitget')).last.body.reduceOnly).toBe('YES');
    expect((await reduce('gate')).last.body.initial.reduce_only).toBe(true);
    expect((await reduce('kucoin')).last.body.reduceOnly).toBe(true);
    expect((await reduce('bingx')).last.body.reduceOnly).toBe('true');
  });

  it('bybit spot: a stop order, not a take profit or stop loss of a holding', async () => {
    const { last } = await place({ id: 'bybit', symbol: SPOT, when: 'above' });
    expect(last).toMatchObject({ path: '/v5/order/create', body: { category: 'spot', side: 'Buy', orderFilter: 'StopOrder', triggerPrice: '110000' } });
    expect(last.body).not.toHaveProperty('reduceOnly');
    expect(last.body).not.toHaveProperty('triggerDirection');
  });

  it('okx: an entry is a trigger order that keeps its limit price and the client id', async () => {
    const spot = await place({ id: 'okx', symbol: SPOT, type: 'limit', when: 'above', params: { clientOrderId: 'mine1' } });
    expect(spot.last).toMatchObject({
      path: '/api/v5/trade/order-algo',
      body: { ordType: 'trigger', tdMode: 'cash', triggerPx: '110000', orderPx: '111000', algoClOrdId: 'mine1' },
    });
    const swap = await place({ id: 'okx', symbol: LINEAR, when: 'below' });
    expect(swap.last.body).toMatchObject({ ordType: 'trigger', tdMode: 'cross', triggerPx: '90000', orderPx: '-1' });
    expect(swap.last.body).not.toHaveProperty('triggerDirection');
  });

  it('okx: an exit is a conditional order, the kind that may be reduce-only', async () => {
    const params = { reduceOnly: true, clientOrderId: 'mine2' };
    const stop = await place({ id: 'okx', symbol: LINEAR, type: 'limit', side: 'sell', when: 'below', params });
    expect(stop.last.body).toMatchObject({ ordType: 'conditional', slTriggerPx: '90000', slOrdPx: '91000', reduceOnly: true, algoClOrdId: 'mine2' });
    const profit = await place({ id: 'okx', symbol: LINEAR, side: 'sell', when: 'above', params });
    expect(profit.last.body).toMatchObject({ ordType: 'conditional', tpTriggerPx: '110000', tpOrdPx: '-1', reduceOnly: true });
  });

  it('bitget: a plan order with its own side and limit price', async () => {
    const swap = await place({ id: 'bitget', symbol: LINEAR, type: 'limit', side: 'sell', when: 'below' });
    expect(swap.last).toMatchObject({
      path: '/api/v2/mix/order/place-plan-order',
      body: { planType: 'normal_plan', side: 'sell', triggerPrice: 90_000, executePrice: '91000', triggerType: 'fill_price' },
    });
    expect(swap.last.body).not.toHaveProperty('triggerDirection');
    const spot = await place({ id: 'bitget', symbol: SPOT, side: 'sell', when: 'above' });
    expect(spot.last).toMatchObject({ path: '/api/v2/spot/trade/place-plan-order', body: { planType: 'amount', side: 'sell', size: '0.01', triggerPrice: 110_000 } });
  });

  it('watches the last price, as the orders this server keeps do', async () => {
    const bodies: Record<string, any>[] = [];
    for (const id of ['bitget', 'kucoin', 'bingx']) bodies.push((await place({ id, symbol: LINEAR, when: 'above' })).last.body);
    expect(bodies).toMatchObject([{ triggerType: 'fill_price' }, { stopPriceType: 'TP' }, { workingType: 'CONTRACT_PRICE' }]);
    // ccxt passes a name it does not know on to the exchange.
    for (const body of bodies) expect(body).not.toHaveProperty('triggerPriceType');
  });

  it('htx coin-margined: carries the offset, the leverage and a market price kind', async () => {
    const { last } = await place({ id: 'htx', symbol: INVERSE, side: 'sell', when: 'below', params: { offset: 'open', leverage: 5 } });
    expect(last).toMatchObject({
      path: '/swap-api/v1/swap_trigger_order',
      body: { direction: 'sell', offset: 'open', trigger_type: 'le', trigger_price: '90000', order_price_type: 'optimal_20', lever_rate: 5 },
    });
    const close = await place({ id: 'htx', symbol: INVERSE, type: 'limit', side: 'sell', when: 'below', params: { offset: 'close', reduceOnly: true } });
    expect(close.last.body).toMatchObject({ offset: 'close', trigger_type: 'le', order_price: '91000' });
  });

  it('leaves the kinds an exchange takes wrongly to this server', async () => {
    // Refused before anything is sent: a wrong trigger fills at once.
    await refused({ id: 'htx', symbol: LINEAR, type: 'limit', when: 'above' });
    await refused({ id: 'htx', symbol: 'BTC/USD:BTC-270101', type: 'limit', when: 'above', params: { offset: 'open' } });
    await refused({ id: 'htx', symbol: SPOT, when: 'above' });
    await refused({ id: 'bitget', symbol: INVERSE, when: 'above' });
    await refused({ id: 'hyperliquid', symbol: 'BTC/USDC:USDC', when: 'above' });
    // The amount of a market buy is read as money there.
    await refused({ id: 'gate', symbol: SPOT, when: 'above' });
    await refused({ id: 'bitget', symbol: SPOT, when: 'above' });
  });

  it('is refused together with attached exits: nobody has seen the exchanges take both', async () => {
    for (const id of ['bybit', 'okx', 'bitget', 'kucoin', 'bingx']) await refused({ id, symbol: LINEAR, type: 'limit', when: 'above', exits: true });
  });
});

describe('a unified account', () => {
  it('bitget: refuses a trigger order, which would go out as an ordinary one', async () => {
    const unified: Reply = (path) => (path === '/api/v3/account/settings' ? { code: '00000', data: { accountMode: 'unified' } } : {});
    await refused({ id: 'bitget', symbol: LINEAR, when: 'above', options: { uta: true } });
    await refused({ id: 'bitget', symbol: LINEAR, when: 'above', options: { uta: undefined }, reply: unified });
  });

  it('bitget: does not take a failed look at the account for a classic one', async () => {
    const down: Reply = (path) => {
      if (path === '/api/v3/account/settings') throw new TypeError('fetch failed');
      return {};
    };
    const { orders, error } = await place({ id: 'bitget', symbol: LINEAR, when: 'above', options: { uta: undefined }, reply: down });
    expect(orders).toEqual([]);
    expect(error).toBeInstanceOf(ccxt.NetworkError);
  });

  it('kucoin futures: names the direction by the kind of the trigger', async () => {
    const at = async (when: When, side: Side) => (await place({ id: 'kucoin', symbol: LINEAR, side, when, options: { uta: true } })).last;
    expect(await at('above', 'buy')).toMatchObject({ path: '/api/ua/v2/unified/order/place', body: { triggerDirection: 'UP' } });
    expect(await at('below', 'buy')).toMatchObject({ body: { triggerDirection: 'DOWN' } });
    expect((await at('below', 'sell')).body).not.toHaveProperty('reduceOnly');
  });
});

describe('attached exits', () => {
  it('reach the exchange as its own fields', async () => {
    const at = async (id: string, symbol: string, more: Partial<Asked> = {}) => (await place({ id, symbol, type: 'limit', exits: true, ...more })).last.body;
    for (const symbol of [LINEAR, INVERSE]) expect(await at('bybit', symbol)).toMatchObject({ takeProfit: '120000', stopLoss: '80000' });
    expect(await at('bybit', SPOT)).toMatchObject({ takeProfit: '120000', stopLoss: '80000', slOrderType: 'Market' });
    for (const symbol of [SPOT, LINEAR, INVERSE]) {
      expect((await at('okx', symbol)).attachAlgoOrds).toMatchObject([{ tpTriggerPx: '120000', tpOrdPx: '-1', slTriggerPx: '80000', slOrdPx: '-1' }]);
    }
    expect(await at('bitget', LINEAR)).toMatchObject({ presetStopSurplusPrice: '120000', presetStopLossPrice: '80000' });
    for (const symbol of [LINEAR, INVERSE]) {
      const body = await at('bingx', symbol);
      expect(JSON.parse(body.stopLoss)).toMatchObject({ stopPrice: 80_000, type: 'STOP_MARKET', workingType: 'CONTRACT_PRICE' });
      expect(JSON.parse(body.takeProfit)).toMatchObject({ stopPrice: 120_000, type: 'TAKE_PROFIT_MARKET', workingType: 'CONTRACT_PRICE' });
      expect(await at('kucoin', symbol)).toMatchObject({ triggerStopUpPrice: '120000', triggerStopDownPrice: '80000', stopPriceType: 'TP' });
    }
  });

  it('hyperliquid: leave at market, a limit at the trigger price may never fill', async () => {
    const { last } = await place({ id: 'hyperliquid', symbol: 'BTC/USDC:USDC', type: 'limit', exits: true });
    const [, profit, stop] = last.body.action.orders;
    expect(profit).toMatchObject({ b: false, r: true, t: { trigger: { isMarket: true, triggerPx: '120000', tpsl: 'tp' } } });
    expect(stop).toMatchObject({ b: false, r: true, t: { trigger: { isMarket: true, triggerPx: '80000', tpsl: 'sl' } } });
  });

  it('are refused where the exchange would drop them: the position would stand unprotected', async () => {
    for (const symbol of [SPOT, LINEAR, INVERSE]) {
      await refused({ id: 'binance', symbol, type: 'limit', exits: true });
      await refused({ id: 'gate', symbol, type: 'limit', exits: true });
      await refused({ id: 'htx', symbol, type: 'limit', exits: true, params: { offset: 'open' } });
    }
    await refused({ id: 'kucoin', symbol: SPOT, type: 'limit', exits: true });
    await refused({ id: 'bingx', symbol: SPOT, type: 'limit', exits: true });
    await refused({ id: 'bitget', symbol: SPOT, type: 'limit', exits: true });
    await refused({ id: 'bitget', symbol: INVERSE, type: 'limit', exits: true });
  });

  it('are refused for the orders an exchange does not take them with', async () => {
    await refused({ id: 'bybit', symbol: SPOT, type: 'market', exits: true });
    await refused({ id: 'okx', symbol: SPOT, type: 'market', side: 'buy', exits: true });
    // Up and down of a short are read differently by its docs and by ccxt: not without a real order.
    await refused({ id: 'kucoin', symbol: LINEAR, side: 'sell', exits: true });
    expect((await place({ id: 'okx', symbol: SPOT, type: 'market', side: 'sell', exits: true })).orders).toHaveLength(1);
  });
});

describe('nativeOrders', () => {
  const both = { trigger_orders: true, attached_tp_sl: true };
  const triggers = { trigger_orders: true, attached_tp_sl: false };
  const none = { trigger_orders: false, attached_tp_sl: false };

  it.each([
    ['binance', SPOT, triggers], ['binance', LINEAR, triggers], ['binance', INVERSE, triggers],
    ['bybit', SPOT, both], ['bybit', LINEAR, both], ['bybit', INVERSE, both], ['bybit', DATED, both],
    ['okx', SPOT, both], ['okx', LINEAR, both], ['okx', INVERSE, both],
    ['bitget', SPOT, triggers], ['bitget', LINEAR, both], ['bitget', INVERSE, none],
    ['gate', SPOT, triggers], ['gate', LINEAR, triggers], ['gate', INVERSE, triggers],
    ['kucoin', SPOT, triggers], ['kucoin', LINEAR, both], ['kucoin', INVERSE, both],
    ['htx', SPOT, triggers], ['htx', LINEAR, none], ['htx', INVERSE, triggers], ['htx', 'BTC/USD:BTC-270101', none],
    ['bingx', SPOT, triggers], ['bingx', LINEAR, both], ['bingx', INVERSE, both],
    ['hyperliquid', 'BTC/USDC:USDC', { trigger_orders: false, attached_tp_sl: true }],
    ['bybit', 'BTC/USDT:USDT-270101-100000-C', none],
  ])('%s %s', async (id, symbol, abilities) => {
    exchange(id);
    expect(await (await provider()).nativeOrders!(symbol)).toEqual(abilities);
  });

  it('knows the other names of an exchange', async () => {
    const at = async (id: string, markets: string) => {
      exchange(id, { markets });
      return (await provider()).nativeOrders!(LINEAR);
    };
    expect(await at('bybiteu', 'bybit')).toEqual(both);
    expect(await at('myokx', 'okx')).toEqual(both);
    expect(await at('binanceusdm', 'binance')).toEqual(triggers);
    expect(await at('kucoinfutures', 'kucoin')).toEqual(both);
  });

  it('claims nothing for an exchange whose requests were not checked', async () => {
    exchange('blofin', { markets: 'okx' });
    expect(await (await provider()).nativeOrders!(LINEAR)).toEqual(none);
  });
});

describe('open orders', () => {
  const paths = (sent: Sent[]) => sent.map((r) => r.path);
  const list = async (id: string, symbol: string | undefined, options: object = {}, reply: Reply = beforeOrder) => {
    const { sent } = exchange(id, { options, reply });
    return { orders: (await (await trading()).fetchOpenOrders(symbol)) as any[], sent };
  };
  const EMPTY: Record<string, unknown> = {
    okx: { code: '0', data: [] },
    bitget: { code: '00000', data: { entrustedList: [], orderList: [] } },
    kucoin: { code: '200000', data: { items: [] } },
    htx: { status: 'ok', data: { orders: [] }, ts: 1 },
  };
  const empty = (id: string): Reply => (path) => {
    const first = beforeOrder(path, {});
    return Object.keys(first as object).length ? first : (EMPTY[id] ?? []);
  };

  it.each([
    ['binance', LINEAR, ['/fapi/v1/openOrders', '/fapi/v1/openAlgoOrders']],
    ['binance', INVERSE, ['/dapi/v1/openOrders', '/dapi/v1/openAlgoOrders']],
    ['binance', SPOT, ['/api/v3/openOrders']],
    ['okx', SPOT, ['/api/v5/trade/orders-pending', '/api/v5/trade/orders-algo-pending', '/api/v5/trade/orders-algo-pending']],
    ['bitget', SPOT, ['/api/v2/spot/trade/unfilled-orders', '/api/v2/spot/trade/current-plan-order']],
    ['bitget', LINEAR, ['/api/v2/mix/order/orders-pending', '/api/v2/mix/order/orders-plan-pending', '/api/v2/mix/order/orders-plan-pending']],
    ['gate', SPOT, ['/api/v4/spot/open_orders', '/api/v4/spot/price_orders']],
    ['gate', LINEAR, ['/api/v4/futures/usdt/orders', '/api/v4/futures/usdt/price_orders']],
    ['kucoin', SPOT, ['/api/v1/orders', '/api/v1/stop-order']],
    ['kucoin', LINEAR, ['/api/v1/orders', '/api/v1/stopOrders']],
    ['htx', INVERSE, ['/swap-api/v1/swap_openorders', '/swap-api/v1/swap_trigger_openorders']],
  ])('%s %s: the trigger orders are read with the plain ones', async (id, symbol, expected) => {
    expect(paths((await list(id, symbol, {}, empty(id))).sent).sort()).toEqual([...expected].sort());
  });

  it('one list has them all on Bybit', async () => {
    const { sent } = await list('bybit', LINEAR, {}, () => ({ retCode: 0, result: { list: [] } }));
    expect(paths(sent)).toEqual(['/v5/order/realtime']);
  });

  it('come back together, a trigger order with its price', async () => {
    const plain = { orderId: 1, symbol: 'BTCUSDT', status: 'NEW', clientOrderId: 'a', price: '90000', origQty: '0.01', executedQty: '0', type: 'LIMIT', side: 'BUY', positionSide: 'BOTH', time: 1 };
    const algo = { algoId: 2, clientAlgoId: 'b', algoType: 'CONDITIONAL', orderType: 'STOP_MARKET', symbol: 'BTCUSDT', side: 'BUY', positionSide: 'BOTH', quantity: '0.01', algoStatus: 'NEW', triggerPrice: '110000', price: '0', createTime: 2 };
    const { orders } = await list('binance', LINEAR, {}, (path) => (path.endsWith('openAlgoOrders') ? [algo] : [plain]));
    expect(orders.map((o) => [o.id, o.triggerPrice])).toEqual([['1', undefined], ['2', 110_000]]);
  });

  it('okx: a reduce-only stop shows its trigger price and the client id it was sent with', async () => {
    const algo = { algoId: '9', algoClOrdId: 'mine2', clOrdId: '', instId: 'BTC-USDT-SWAP', instType: 'SWAP', ordType: 'conditional', side: 'sell', slTriggerPx: '90000', slOrdPx: '-1', tpTriggerPx: '', tpOrdPx: '', state: 'live', sz: '1', cTime: '1700000000000' };
    const { orders } = await list('okx', LINEAR, {}, (path, body) => ({ code: '0', data: /conditional/.test(body.ordType ?? '') ? [algo] : [] }));
    expect(orders).toMatchObject([{ id: '9', triggerPrice: 90_000, clientOrderId: 'mine2' }]);
  });

  it('fail as a whole when the trigger orders cannot be read: a hidden order is worse than an error', async () => {
    const down: Reply = (path) => {
      if (path.endsWith('openAlgoOrders')) throw new TypeError('fetch failed');
      return [];
    };
    await expect(list('binance', LINEAR, {}, down)).rejects.toBeInstanceOf(ccxt.NetworkError);
  });

  it('without a symbol are those of the market the account is on', async () => {
    const read = async (id: string, defaultType: string) => paths((await list(id, undefined, { defaultType }, empty(id))).sent).sort();
    expect(await read('binance', 'spot')).toEqual(['/api/v3/openOrders']);
    // Margin open orders are refused instead of reading the spot account (#468).
    await expect(read('binance', 'margin')).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    expect(await read('binance', 'future')).toEqual(['/fapi/v1/openAlgoOrders', '/fapi/v1/openOrders']);
    expect(await read('gate', 'future')).toEqual(['/api/v4/futures/usdt/orders', '/api/v4/futures/usdt/price_orders']);
    expect(await read('gate', 'spot')).toEqual(['/api/v4/spot/open_orders', '/api/v4/spot/price_orders']);
  });
});

describe('cancelling', () => {
  const cancel = async (id: string, symbol: string, reply: Reply, options: object = {}) => {
    const { sent } = exchange(id, { reply, options });
    const error = await (await trading()).cancelOrder('123', symbol).then(() => undefined, (e: any) => e);
    return { sent: sent.filter((r) => !r.path.endsWith('/account/accounts')), error };
  };
  const REFUSED: Record<string, () => Response> = {
    binance: () => refusal(400, { code: -2011, msg: 'Unknown order sent.' }),
    bybit: () => refusal(200, { retCode: 170213, retMsg: 'Order does not exist.', result: {} }),
    okx: () => refusal(200, { code: '1', data: [{ sCode: '51400', sMsg: 'Cancellation failed as the order has been filled, canceled or does not exist.' }], msg: '' }),
    bitget: () => refusal(400, { code: '43001', msg: 'The order does not exist' }),
    gate: () => refusal(404, { label: 'ORDER_NOT_FOUND', message: 'Order not found' }),
    kucoin: () => refusal(200, { code: '400100', msg: 'order_not_exist_or_not_allow_to_cancel' }),
    htx: () => refusal(200, { status: 'ok', data: { errors: [{ order_id: '123', err_code: 1061, err_msg: 'This order does not exist.' }], successes: '' }, ts: 1 }),
  };

  it.each([
    ['binance', LINEAR, ['/fapi/v1/order', '/fapi/v1/algoOrder']],
    ['binance', INVERSE, ['/dapi/v1/order', '/dapi/v1/algoOrder']],
    ['okx', LINEAR, ['/api/v5/trade/cancel-order', '/api/v5/trade/cancel-algos']],
    ['bitget', SPOT, ['/api/v2/spot/trade/cancel-order', '/api/v2/spot/trade/cancel-plan-order']],
    ['bitget', LINEAR, ['/api/v2/mix/order/cancel-order', '/api/v2/mix/order/cancel-plan-order', '/api/v2/mix/order/cancel-plan-order']],
    ['gate', SPOT, ['/api/v4/spot/orders/123', '/api/v4/spot/price_orders/123']],
    ['gate', LINEAR, ['/api/v4/futures/usdt/orders/123', '/api/v4/futures/usdt/price_orders/123']],
    ['kucoin', SPOT, ['/api/v1/orders/123', '/api/v1/stop-order/123']],
    ['htx', INVERSE, ['/swap-api/v1/swap_cancel', '/swap-api/v1/swap_trigger_cancel']],
  ])('%s %s: an id the plain orders do not know is looked for among the trigger orders', async (id, symbol, expected) => {
    const { sent, error } = await cancel(id, symbol, REFUSED[id]);
    expect(sent.map((r) => r.path)).toEqual(expected);
    // Known to neither: the first answer is the one to show.
    expect(error).toBeInstanceOf(ccxt.ExchangeError);
  });

  it('bybit spot: goes through the kinds of orders', async () => {
    const { sent } = await cancel('bybit', SPOT, REFUSED.bybit);
    expect(sent.map((r) => r.body.orderFilter)).toEqual(['Order', 'StopOrder', 'tpslOrder']);
  });

  it('ends with the first list that knows the order', async () => {
    const plain = await cancel('binance', LINEAR, () => ({ orderId: 123, symbol: 'BTCUSDT', status: 'CANCELED' }));
    expect(plain).toMatchObject({ error: undefined, sent: [{ path: '/fapi/v1/order' }] });
    const algo = await cancel('binance', LINEAR, (path) => (path.endsWith('algoOrder') ? { algoId: 123, code: '200', msg: 'success' } : REFUSED.binance()));
    expect(algo.error).toBeUndefined();
  });

  it('bitget: an answer that names no cancelled order is a refusal', async () => {
    const nothing: Reply = (path) => (path.endsWith('cancel-plan-order') ? { code: '00000', data: { successList: [], failureList: [] } } : REFUSED.bitget());
    const { sent, error } = await cancel('bitget', LINEAR, nothing);
    expect(sent).toHaveLength(3);
    expect(error).toBeInstanceOf(ccxt.ExchangeError);
    const second = await cancel('bitget', LINEAR, (path, body) =>
      path.endsWith('cancel-plan-order') && body.planType === 'profit_loss' ? { code: '00000', data: { successList: [{ orderId: '123', clientOid: 'x' }], failureList: [] } } : nothing(path, body));
    expect(second.error).toBeUndefined();
  });

  it('stops at an answer that never came: the order may be cancelled already', async () => {
    const lost: Reply = () => {
      throw new TypeError('fetch failed');
    };
    const { sent, error } = await cancel('binance', LINEAR, lost);
    expect(sent).toHaveLength(1);
    expect(error).toBeInstanceOf(ccxt.NetworkError);
    const later = await cancel('binance', LINEAR, (path, body) => (path.endsWith('algoOrder') ? lost(path, body) : REFUSED.binance()));
    expect(later.error).toBeInstanceOf(ccxt.NetworkError);
  });

  it('stops at a refused key', async () => {
    const { sent, error } = await cancel('binance', LINEAR, () => refusal(401, { code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' }));
    expect(sent).toHaveLength(1);
    expect(error).toBeInstanceOf(ccxt.AuthenticationError);
  });
});
