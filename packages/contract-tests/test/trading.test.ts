/** Orders on a paper account: placing, canceling, conditional orders, leverage, transfers and proposals of an agent. */

import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { get, refused, run, sendCommand, StreamClient } from '../src/client';
import { conditionalOrderSchema, tickerSchema } from '@profitmaker/types/contract';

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

describe('conditional orders', () => {
  const stop = (extra: object = {}) => ({ ...spot(), side: 'sell' as const, amount: 0.001, kind: 'stop_loss' as const, when: 'below' as const, trigger_price: Math.round(price / 3), ...extra });

  it('wait on the server until they are canceled', async () => {
    const order = await run('alice', 'conditional.create', stop());
    expect(order).toMatchObject({ kind: 'stop_loss', status: 'active', when: 'below', order_type: 'market', order_id: null, fired_ts_us: null });
    const active = async () => (await run('alice', 'conditional.list', { status: 'active' })).orders.map((o) => o.id);
    expect(await active()).toContain(order.id);
    expect((await run('bob', 'conditional.list', { status: 'all' })).orders.map((o) => o.id)).not.toContain(order.id);
    await refused('bob', 'conditional.cancel', { id: order.id }, 'NOT_FOUND');
    expect(await run('alice', 'conditional.cancel', { id: order.id })).toMatchObject({ status: 'canceled' });
    expect(await active()).not.toContain(order.id);
    expect((await run('alice', 'conditional.list', { status: 'all' })).orders.map((o) => o.id)).toContain(order.id);
  });

  it('place their order when the price is there, and cancel the rest of their group', async () => {
    const page = await StreamClient.signedIn('alice');
    try {
      const oco_group = crypto.randomUUID();
      const rest = await run('alice', 'conditional.create', stop({ oco_group }));
      const now = await run('alice', 'conditional.create', { ...stop({ oco_group }), kind: 'trigger', trigger_price: Math.round(price * 2) });
      const settled = (id: string, status: string) =>
        page.next('state:changed', (m) => m.event.domain === 'conditional_order' && m.event.id === id && (m.event.data as { status?: string } | null)?.status === status);
      const fired = conditionalOrderSchema.parse((await settled(now.id, 'placed')).event.data);
      expect(fired.order_id).toBeString();
      expect(fired.fired_ts_us!).toBeGreaterThanOrEqual(fired.created_ts_us);
      await settled(rest.id, 'canceled');
    } finally {
      page.close();
    }
  });

  it('trail the price by a percent, also by steps in time', async () => {
    const { when: _when, trigger_price: _price, ...base } = stop();
    const trailing = await run('alice', 'conditional.create', { ...base, kind: 'trailing_stop', trail_percent: 10 });
    expect(trailing).toMatchObject({ kind: 'trailing_stop', trail_percent: 10, trigger_price: null });
    const steps = [{ after_us: 0, percent: 10 }, { after_us: 60_000_000, percent: 2 }];
    const stepped = await run('alice', 'conditional.create', { ...base, kind: 'trailing_stop', steps });
    expect(stepped.steps).toEqual(steps);
    for (const { id } of [trailing, stepped]) await run('alice', 'conditional.cancel', { id });
  });

  it('are refused without a level, a direction or a trailing distance', async () => {
    const { when: _when, ...noWhen } = stop();
    const { trigger_price: _price, ...noPrice } = stop();
    await refused('alice', 'conditional.create', noWhen, 'BAD_REQUEST');
    await refused('alice', 'conditional.create', noPrice, 'BAD_REQUEST');
    await refused('alice', 'conditional.create', { ...stop(), kind: 'trailing_stop' }, 'BAD_REQUEST');
    await refused('alice', 'conditional.create', stop({ order_type: 'limit' }), 'BAD_REQUEST');
    await refused('api', 'conditional.create', stop(), 'FORBIDDEN');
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
