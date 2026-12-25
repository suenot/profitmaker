/** Conditional orders on a paper account: the server watches the price and places the order when it is there. */

import { beforeAll, describe, expect, it } from 'bun:test';
import { get, refused, run, StreamClient } from '../src/client';
import { conditionalOrderSchema, tickerSchema } from '@profitmaker/types/contract';

let account = { account_id: '', exchange: '' };
let price = 0;
const spot = () => ({ ...account, market: 'spot' as const, symbol: 'BTC/USDT' });

beforeAll(async () => {
  const { accounts } = await run('alice', 'accounts.list', {});
  const paper = accounts.find((a) => a.exchange === 'binance')!;
  account = { account_id: paper.id, exchange: paper.exchange };
  price = (await get(tickerSchema, '/api/v2/market/ticker', { exchange: 'binance', symbol: 'BTC/USDT' })).last!;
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
