/** Orders on a paper account: placing, canceling, leverage, transfers and proposals of an agent. */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { expectError, get, refused, run, send, sendCommand, StreamClient } from '../src/client';
import { marketInfoSchema, tickerSchema } from '@profitmaker/types/contract';

const NOWHERE = '00000000-0000-4000-8000-00000000dead';
let account = { account_id: '', exchange: '' };
let price = 0;
const spot = () => ({ ...account, market: 'spot' as const, symbol: 'BTC/USDT' });
/** A buy far under the price: it rests in the book. */
const resting = (extra: object = {}) => ({ ...spot(), side: 'buy' as const, type: 'limit' as const, amount: 0.01, price: Math.round(price / 2), ...extra });

beforeAll(async () => {
  const { accounts } = await run('alice', 'accounts.list', {});
  const paper = accounts.find((a) => a.exchange === 'binance')!;
  account = { account_id: paper.id, exchange: paper.exchange };
  price = (await get(tickerSchema, '/api/v2/market/ticker', { exchange: 'binance', symbol: 'BTC/USDT' })).last!;
});

describe('orders', () => {
  it('rest in the book, are listed and can be canceled', async () => {
    const order = await run('alice', 'orders.place', resting({ time_in_force: 'GTC' }));
    expect(order).toMatchObject({ symbol: 'BTC/USDT', side: 'buy', type: 'limit', status: 'open', amount: 0.01, price: Math.round(price / 2) });
    const open = async () => (await run('alice', 'account.orders', { ...spot(), status: 'open' })).orders.map((o) => o.id);
    expect(await open()).toContain(order.id);
    const canceled = await run('alice', 'orders.cancel', { ...spot(), order_id: order.id });
    expect(canceled).toMatchObject({ account_id: account.account_id, order_id: order.id });
    expect(await open()).not.toContain(order.id);
  });

  it('at market fill at once', async () => {
    const order = await run('alice', 'orders.place', { ...spot(), side: 'buy', type: 'market', amount: 0.001 });
    expect(order).toMatchObject({ type: 'market', status: 'closed', filled: 0.001 });
    expect((await run('alice', 'account.myTrades', spot())).trades.length).toBeGreaterThan(0);
  });

  it('are canceled together', async () => {
    const [a, b] = [await run('alice', 'orders.place', resting()), await run('alice', 'orders.place', resting())];
    const out = await run('alice', 'orders.cancelAll', spot());
    expect(out.canceled).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(out.failed).toEqual([]);
    expect((await run('alice', 'account.orders', { ...spot(), status: 'open' })).orders).toEqual([]);
  });

  it('are refused when they make no sense, with the reason in the code', async () => {
    await refused('alice', 'orders.place', { ...spot(), side: 'buy', type: 'limit', amount: 0.01 }, 'BAD_REQUEST');
    await refused('alice', 'orders.place', resting({ amount: -1 }), 'BAD_REQUEST');
    await refused('alice', 'orders.place', resting({ time_in_force: 'DAY' }), 'BAD_REQUEST');
    await refused('alice', 'orders.place', resting({ trigger_price: price }), 'BAD_REQUEST');
    await refused('alice', 'orders.place', resting({ amount: 0.00001 }), 'INVALID_ORDER');
    await refused('alice', 'orders.place', resting({ amount: 1_000_000 }), 'INSUFFICIENT_FUNDS');
    await refused('alice', 'orders.cancel', { ...spot(), order_id: 'never-was' }, 'NOT_FOUND');
    await refused('alice', 'orders.place', resting({ account_id: NOWHERE }), 'NOT_FOUND');
  });

  it('are placed by a person only, never by an access token', async () => {
    for (const [name, input] of [
      ['orders.place', resting()],
      ['orders.cancel', { ...spot(), order_id: '1' }],
      ['orders.cancelAll', spot()],
      ['account.setLeverage', { ...account, symbols: ['BTC/USDT:USDT'], leverage: 5 }],
      ['account.transfer', { ...account, currency: 'USDT', amount: 1, from: 'spot', to: 'funding' }],
    ] as const) {
      await refused('api', name, input, 'FORBIDDEN');
      await refused('nobody', name, input, 'UNAUTHORIZED');
    }
  });

  it('are refused from a page that was loaded in the other mode', async () => {
    const from = (mode: string) => ({ headers: { 'x-profitmaker-expect-mode': mode } });
    await refused('alice', 'orders.place', resting(), 'CONFLICT', from('live'));
    await refused('alice', 'orders.place', resting(), 'BAD_REQUEST', from('paper'));
    const { id } = await run('alice', 'orders.place', resting(), from('demo'));
    await run('alice', 'orders.cancel', { ...spot(), order_id: id }, from('demo'));
  });
});

describe('own orders on the stream', () => {
  let page: StreamClient;
  afterEach(() => page?.close());

  const channel = (extra: object = {}) => ({ ...spot(), type: 'orders' as const, ...extra });
  function subscribe(asked = channel()) {
    const id = page.id();
    page.send({ op: 'subscribe', id, channel: asked });
    return id;
  }
  async function refusal(caller: 'alice' | 'bob' | 'api' | 'nobody', asked = channel()) {
    page?.close();
    page = caller === 'nobody' ? await StreamClient.open() : await StreamClient.signedIn(caller);
    const id = subscribe(asked);
    const { error, fatal } = await page.next('error', (m) => m.id === id);
    expect(fatal).toBe(true);
    return error.code;
  }

  // The Bun server has no such stream; its clients ask for the list.
  it.skipIf(!!Bun.env.CONTRACT_SERVER_CMD)('are refused by a server that does not stream them', async () => {
    expect(await refusal('alice')).toBe('NOT_SUPPORTED');
  });

  describe.skipIf(!Bun.env.CONTRACT_SERVER_CMD)('of a server that streams them', () => {
    it('come whole first, then each one that changed', async () => {
      const before = await run('alice', 'orders.place', resting());
      page = await StreamClient.signedIn('alice');
      const id = subscribe();
      const { topic, transport } = await page.next('subscribed', (m) => m.id === id);
      expect(transport).toBe('push');
      const first = await page.next('orders', (m) => m.topic === topic);
      expect([first.snapshot, first.data.account_id]).toEqual([true, account.account_id]);
      expect(first.data.orders).toContainEqual(expect.objectContaining({ id: before.id, status: 'open' }));

      const { id: order_id } = await run('alice', 'orders.place', resting());
      const told = (status: string) => page.next('orders', (m) => m.topic === topic && !m.snapshot && m.data.orders.some((o) => o.id === order_id && o.status === status));
      await told('open');
      await run('alice', 'orders.cancel', { ...spot(), order_id });
      expect((await told('canceled')).data.orders.map((o) => o.id)).not.toContain(before.id);

      page.send({ op: 'unsubscribe', topic });
      await page.next('unsubscribed', (m) => m.topic === topic);
      const from = page.messages.length;
      await run('alice', 'orders.cancelAll', spot());
      await Bun.sleep(2500);
      expect(page.messages.slice(from).filter((m) => m.op === 'orders')).toEqual([]);
    });

    it('go only to the person whose account it is, once a connection', async () => {
      expect(await refusal('nobody')).toBe('UNAUTHORIZED');
      expect(await refusal('api')).toBe('UNAUTHORIZED');
      expect(await refusal('bob')).toBe('NOT_FOUND');
      expect(await refusal('alice', channel({ account_id: NOWHERE }))).toBe('NOT_FOUND');
      page.close();
      page = await StreamClient.signedIn('alice');
      const [first, second] = [subscribe(), subscribe()];
      expect((await page.next('error', (m) => m.id === second)).error.code).toBe('CONFLICT');
      await page.next('subscribed', (m) => m.id === first);
    });

  });
});

describe('leverage and transfers', () => {
  it('sets leverage to a number and to the most the exchange allows', async () => {
    const symbols = ['BTC/USDT:USDT'];
    expect((await run('alice', 'account.setLeverage', { ...account, symbols, leverage: 5 })).results).toEqual([expect.objectContaining({ symbol: symbols[0], leverage: 5, success: true })]);
    const max = (await run('alice', 'account.setLeverage', { ...account, symbols, leverage: 'max' })).results[0]!;
    expect(max.success).toBe(true);
    expect(max.leverage!).toBeGreaterThan(5);
    const read = (await run('alice', 'account.leverages', { ...account, symbols })).leverages[0]!;
    expect(read.leverage ?? read.long_leverage).toBe(max.leverage!);
  });

  it('moves money between two wallets and refuses a wallet that is not there', async () => {
    const free = async () => (await run('alice', 'account.transferBalances', { ...account, wallet: 'funding' })).balances.find((b) => b.currency === 'USDT')?.free ?? 0;
    const before = await free();
    const { transfer } = await run('alice', 'account.transfer', { ...account, currency: 'usdt', amount: 10, from: 'spot', to: 'funding' });
    expect(transfer).toMatchObject({ currency: 'USDT', amount: 10, from: 'spot', to: 'funding' });
    expect(await free()).toBeCloseTo(before + 10);
    await refused('alice', 'account.transfer', { ...account, currency: 'USDT', amount: 1, from: 'spot', to: 'moon' }, 'BAD_REQUEST');
  });
});

describe('leverage in the order', () => {
  const symbol = 'BTC/USDT:USDT';
  let kucoin = { account_id: '', exchange: 'kucoin' };
  const contract = () => ({ ...kucoin, market: 'futures' as const, symbol, side: 'buy' as const, type: 'market' as const, amount: 0.001 });
  const leverage = async () => {
    const [read] = (await run('alice', 'account.leverages', { ...kucoin, symbols: [symbol] })).leverages;
    return read!.leverage ?? read!.long_leverage;
  };

  beforeAll(async () => {
    const keys = { api_key: 'contract-test-key', secret: 'contract-test-secret', password: 'contract-test-phrase' };
    const made = await run('alice', 'accounts.create', { source: 'auth', exchange: 'kucoin', label: 'Leverage', ...keys });
    kucoin = { account_id: made.id, exchange: made.exchange };
  });
  afterAll(async () => {
    await run('alice', 'accounts.remove', { account_id: kucoin.account_id });
  });

  it('is told by the rules of the market', async () => {
    const carries = async (exchange: string, market: string, of: string) => (await get(marketInfoSchema, '/api/v2/market/info', { exchange, market, symbol: of })).order_leverage;
    expect(await carries('kucoin', 'futures', symbol)).toBe(true);
    expect(await carries('kucoin', 'spot', 'BTC/USDT')).toBe(false);
    expect(await carries('bitfinex', 'futures', symbol)).toBe(true);
    expect(await carries('htx', 'futures', symbol)).toBe(false);
    expect(await carries('binance', 'futures', symbol)).toBe(false);
  });

  it('is the leverage of the position, unless the order only reduces it', async () => {
    await run('alice', 'orders.place', { ...contract(), leverage: 12 });
    expect(await leverage()).toBe(12);
    await run('alice', 'orders.place', { ...contract(), leverage: 15 });
    expect(await leverage()).toBe(15);
    await run('alice', 'orders.place', { ...contract(), side: 'sell', amount: 0.002, reduce_only: true, leverage: 20 });
    expect(await leverage()).toBe(15);
  });

  it('is refused where the exchange keeps it as a setting, and on spot', async () => {
    const on = { ...account, market: 'futures' as const, symbol, side: 'buy' as const, amount: 0.01, leverage: 3 };
    const error = await refused('alice', 'orders.place', { ...on, type: 'market' }, 'NOT_SUPPORTED');
    expect(error.message).toBe('binance takes no leverage with an order of BTC/USDT:USDT; account.setLeverage changes the setting of a contract');
    await refused('alice', 'orders.place', resting({ leverage: 3 }), 'NOT_SUPPORTED');
    await refused('alice', 'conditional.create', { ...on, kind: 'trigger', when: 'below', trigger_price: 1 }, 'NOT_SUPPORTED');
    await refused('alice', 'orders.propose', { ...on, type: 'market', wait_s: 0 }, 'NOT_SUPPORTED');
    for (const wrong of [0, 1.5, 1001]) await refused('alice', 'orders.place', { ...contract(), leverage: wrong }, 'BAD_REQUEST');
  });

  it('is kept by a conditional order until it goes out', async () => {
    const page = await StreamClient.signedIn('alice');
    try {
      const { type: _type, ...entry } = contract();
      const order = await run('alice', 'conditional.create', { ...entry, kind: 'trigger', when: 'below', trigger_price: Math.round(price * 2), leverage: 25 });
      expect(order.leverage).toBe(25);
      await page.next('state:changed', (m) => m.event.domain === 'conditional_order' && m.event.id === order.id && (m.event.data as { status?: string } | null)?.status === 'placed');
      expect(await leverage()).toBe(25);
    } finally {
      page.close();
    }
  });
});

describe('proposals', () => {
  /** Alice's open page: it says it has shown the order, as the terminal does. */
  let page: StreamClient;
  afterEach(() => page?.close());

  async function propose(input: object = {}) {
    page = await StreamClient.signedIn('alice');
    const answer = sendCommand('alice', 'orders.propose', { ...resting(), note: 'the test says so', wait_s: 10, ...input });
    const shown = await page.next('ui:command', (m) => m.type === 'propose_order');
    page.send({ op: 'ui:result', command_id: shown.command_id, ok: true });
    const payload = shown.payload as { proposal_id: string; note: string; order: { symbol: string } };
    return { id: payload.proposal_id, payload, answer: async () => (await answer).json() as Promise<{ status: string; order: { id: string } | null }> };
  }

  it('are placed once the owner confirms, exactly once', async () => {
    const { id, payload, answer } = await propose();
    expect(payload).toMatchObject({ note: 'the test says so', order: { symbol: 'BTC/USDT' } });
    await refused('api', 'orders.confirmProposal', { proposal_id: id }, 'FORBIDDEN');
    await refused('bob', 'orders.confirmProposal', { proposal_id: id }, 'NOT_FOUND');
    expect(await run('alice', 'orders.confirmProposal', { proposal_id: id })).toMatchObject({ status: 'placed' });
    const settled = await answer();
    expect(settled.status).toBe('placed');
    await refused('alice', 'orders.confirmProposal', { proposal_id: id }, 'BAD_REQUEST');
    await run('alice', 'orders.cancel', { ...spot(), order_id: settled.order!.id });
  });

  it('are dropped when the owner rejects', async () => {
    const { id, answer } = await propose();
    expect(await run('alice', 'orders.rejectProposal', { proposal_id: id })).toMatchObject({ status: 'rejected', order: null });
    expect(await answer()).toMatchObject({ status: 'rejected', order: null });
    await refused('alice', 'orders.confirmProposal', { proposal_id: id }, 'BAD_REQUEST');
  });

  it('need an open page', async () => {
    await refused('bob', 'orders.propose', { ...resting(), wait_s: 0 }, 'NO_UI_CLIENT');
    await refused('alice', 'orders.confirmProposal', { proposal_id: NOWHERE }, 'NOT_FOUND');
  });
});

describe('margin orders', () => {
  const margin = () => ({ ...account, market: 'margin' as const, symbol: 'BTC/USDT' });

  it('refuses market: "margin" without margin_mode on every order and account read', async () => {
    await refused('alice', 'orders.place', { ...margin(), side: 'buy', type: 'limit', amount: 0.01, price: Math.round(price / 2) }, 'BAD_REQUEST');
    await refused('alice', 'orders.propose', { ...margin(), side: 'buy', type: 'limit', amount: 0.01, price: Math.round(price / 2), wait_s: 0 }, 'BAD_REQUEST');
    await refused('alice', 'orders.cancel', { ...margin(), order_id: '1' }, 'BAD_REQUEST');
    await refused('alice', 'orders.cancelAll', margin(), 'BAD_REQUEST');
    await refused('alice', 'account.orders', { ...margin(), status: 'open' }, 'BAD_REQUEST');
    await refused('alice', 'account.myTrades', margin(), 'BAD_REQUEST');

    const q = new URLSearchParams({ account_id: account.account_id, exchange: account.exchange, market: 'margin', symbol: 'BTC/USDT' }).toString();
    await expectError(await send('alice', `/api/v2/account/orders?${q}`), 'BAD_REQUEST');
    await expectError(await send('alice', `/api/v2/account/my-trades?${q}`), 'BAD_REQUEST');
  });

  it('refuses margin_mode and loan outside market: "margin"', async () => {
    await refused('alice', 'orders.place', resting({ margin_mode: 'cross' }), 'BAD_REQUEST');
    await refused('alice', 'orders.place', resting({ loan: 'borrow' }), 'BAD_REQUEST');
    await refused('alice', 'orders.propose', { ...resting({ margin_mode: 'cross' }), wait_s: 0 }, 'BAD_REQUEST');
    await refused('alice', 'orders.propose', { ...resting({ loan: 'repay' }), wait_s: 0 }, 'BAD_REQUEST');
    await refused('alice', 'orders.cancel', { ...spot(), order_id: '1', margin_mode: 'cross' }, 'BAD_REQUEST');
    await refused('alice', 'orders.cancelAll', { ...spot(), margin_mode: 'cross' }, 'BAD_REQUEST');
    await refused('alice', 'account.orders', { ...spot(), status: 'open', margin_mode: 'cross' }, 'BAD_REQUEST');
    await refused('alice', 'account.myTrades', { ...spot(), margin_mode: 'cross' }, 'BAD_REQUEST');

    const q = new URLSearchParams({ account_id: account.account_id, exchange: account.exchange, market: 'spot', margin_mode: 'cross' }).toString();
    await expectError(await send('alice', `/api/v2/account/orders?${q}`), 'BAD_REQUEST');
    await expectError(await send('alice', `/api/v2/account/my-trades?${q}`), 'BAD_REQUEST');
  });

  it('reports empty margin_modes and margin_loans on spot in market.info', async () => {
    const info = await get(marketInfoSchema, '/api/v2/market/info', { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' });
    expect(info.margin_modes).toEqual([]);
    expect(info.margin_loans).toEqual([]);
  });

  it('validates symbol refinements on isolated balances and transfers (#497)', async () => {
    await refused('alice', 'account.balances', { ...account, symbol: 'BTC/USDT' }, 'BAD_REQUEST');
    await refused('alice', 'account.balances', { ...account, wallet: 'spot', symbol: 'BTC/USDT' }, 'BAD_REQUEST');
    await refused('alice', 'account.transferBalances', { ...account, wallet: 'isolated' }, 'BAD_REQUEST');
    await refused('alice', 'account.transferBalances', { ...account, wallet: 'spot', symbol: 'BTC/USDT' }, 'BAD_REQUEST');
    await refused('alice', 'account.transfer', { ...account, currency: 'USDT', amount: 10, from: 'spot', to: 'isolated' }, 'BAD_REQUEST');
    await refused('alice', 'account.transfer', { ...account, currency: 'USDT', amount: 10, from: 'isolated', to: 'spot' }, 'BAD_REQUEST');
    await refused('alice', 'account.transfer', { ...account, currency: 'USDT', amount: 10, from: 'spot', to: 'funding', symbol: 'BTC/USDT' }, 'BAD_REQUEST');

    const badBal = new URLSearchParams({ account_id: account.account_id, exchange: account.exchange, wallet: 'spot', symbol: 'BTC/USDT' }).toString();
    await expectError(await send('alice', `/api/v2/account/balances?${badBal}`), 'BAD_REQUEST');
    const badTfBal = new URLSearchParams({ account_id: account.account_id, exchange: account.exchange, wallet: 'isolated' }).toString();
    await expectError(await send('alice', `/api/v2/account/transfer-balances?${badTfBal}`), 'BAD_REQUEST');
  });
});
