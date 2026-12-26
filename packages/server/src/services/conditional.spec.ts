import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnsecuredJWT } from 'jose';
import type { ConditionalRow } from '../db/repositories';
import { ContractError } from '../market/errors';
import { ConditionalEngine, evaluate, toConditionalOrder, trailingLevel, type EngineDeps } from './conditional';
import { heldSignIns } from './heldSignIns';

let seq = 0;
const row = (over: Partial<ConditionalRow> = {}): ConditionalRow => ({
  id: `c${++seq}`,
  userId: 'u1',
  ssoUserId: 'sso-u1',
  accountId: 'paper-1',
  exchange: 'binance',
  market: 'spot',
  symbol: 'BTC/USDT',
  side: 'sell',
  amount: 0.01,
  kind: 'stop_loss',
  when: 'below',
  triggerPrice: 90,
  trailPercent: null,
  trailAmount: null,
  peakPrice: null,
  orderType: 'market',
  limitPrice: null,
  reduceOnly: true,
  ocoGroup: null,
  status: 'active',
  orderId: null,
  message: null,
  grantId: null,
  grantUntilUs: null,
  steps: null,
  entryPrice: null,
  leverage: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  firedAt: null,
  ...over,
});

/** In-memory repositories and price feeds. */
function harness(rows: ConditionalRow[], place: EngineDeps['place'] = async (r) => ({ id: `o-${r.id}` }), hold?: EngineDeps['hold'], now?: () => number) {
  const db = new Map(rows.map((r) => [r.id, { ...r }]));
  const feeds = new Map<string, (price: number) => void>();
  const stops: string[] = [];
  const notified: string[] = [];
  const updates: Array<[string, unknown]> = [];
  let clock = 0;
  const deps: EngineDeps = {
    now: now ?? (() => clock),
    repos: {
      create: vi.fn(),
      listActive: async () => Array.from(db.values()).filter((r) => r.status === 'active').map((r) => ({ ...r })),
      list: vi.fn(),
      countActive: vi.fn(),
      claim: async (id) => {
        const r = db.get(id);
        if (!r || r.status !== 'active') return null;
        if (r.ocoGroup && Array.from(db.values()).some((o) => o.userId === r.userId && o.ocoGroup === r.ocoGroup && o.status === 'triggered')) return null;
        r.status = 'triggered';
        return { ...r };
      },
      get: async (id) => (db.has(id) ? { ...db.get(id)! } : null),
      listTriggered: async () => Array.from(db.values()).filter((r) => r.status === 'triggered').map((r) => ({ ...r })),
      settle: async (id, patch) => {
        const r = db.get(id);
        if (r?.status !== 'triggered') return null;
        Object.assign(r, patch);
        return { ...r };
      },
      update: async (id, patch) => {
        updates.push([id, patch]);
        const r = db.get(id);
        if (!r) return null;
        Object.assign(r, patch);
        return { ...r };
      },
      cancel: vi.fn(),
      cancelGroup: async (userId, group, exceptId) => {
        const out: ConditionalRow[] = [];
        for (const r of db.values()) {
          if (r.userId === userId && r.ocoGroup === group && r.id !== exceptId && r.status === 'active') {
            r.status = 'canceled';
            out.push({ ...r });
          }
        }
        return out;
      },
      listSpentGrants: vi.fn(),
      forgetGrant: vi.fn(),
    },
    watch: (inst, onPrice) => {
      const key = `${inst.exchange}|${inst.market}|${inst.symbol}`;
      feeds.set(key, onPrice);
      return () => {
        stops.push(key);
        feeds.delete(key);
      };
    },
    place: vi.fn(place),
    find: vi.fn(async () => null),
    notify: (r) => notified.push(`${r.id}:${r.status}`),
    ...(hold ? { hold } : {}),
  };
  const engine = new ConditionalEngine(deps);
  const tick = async (price: number, key = 'binance|spot|BTC/USDT') => {
    feeds.get(key)?.(price);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return { engine, deps, db, feeds, stops, notified, updates, tick, setClock: (t: number) => (clock = t) };
}

describe('conditional order rules', () => {
  it('fires a fixed level when the price reaches it', () => {
    expect(evaluate(row({ when: 'below', triggerPrice: 90 }), 90.5).fire).toBe(false);
    expect(evaluate(row({ when: 'below', triggerPrice: 90 }), 90).fire).toBe(true);
    expect(evaluate(row({ kind: 'take_profit', when: 'above', triggerPrice: 110 }), 110.2).fire).toBe(true);
  });

  it('trails a sell below the highest price and a buy above the lowest', () => {
    expect(trailingLevel({ side: 'sell', trailPercent: 2, trailAmount: null }, 100)).toBe(98);
    expect(trailingLevel({ side: 'buy', trailPercent: null, trailAmount: 5 }, 100)).toBe(105);
    const t = row({ kind: 'trailing_stop', triggerPrice: null, trailPercent: 2, peakPrice: 100 });
    expect(evaluate(t, 105)).toEqual({ fire: false, peak: 105 });
    expect(evaluate({ ...t, peakPrice: 105 }, 102.8).fire).toBe(true);
    expect(evaluate({ ...t, peakPrice: 105 }, 103).fire).toBe(false);
  });
});

describe('ConditionalEngine', () => {
  it('loads active orders, fires once, places with the owner identity and stops the feed', async () => {
    const sl = row();
    const h = harness([sl]);
    expect(await h.engine.start()).toBe(1);
    await h.tick(95);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.tick(89);
    await h.tick(88);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
    expect(vi.mocked(h.deps.place).mock.calls[0]![0]).toMatchObject({ id: sl.id, ssoUserId: 'sso-u1', status: 'triggered' });
    expect(h.db.get(sl.id)).toMatchObject({ status: 'placed', orderId: `o-${sl.id}` });
    expect(h.notified).toEqual([`${sl.id}:triggered`, `${sl.id}:placed`]);
    expect(h.stops).toEqual(['binance|spot|BTC/USDT']);
    expect(h.engine.size()).toBe(0);
  });

  it('a placed order cancels its group; a failed one leaves the rest on guard', async () => {
    const tp = row({ kind: 'take_profit', when: 'above', triggerPrice: 110, ocoGroup: 'g1' });
    const sl = row({ ocoGroup: 'g1' });
    const h = harness([tp, sl]);
    await h.engine.start();
    await h.tick(111);
    expect(h.db.get(sl.id)!.status).toBe('canceled');
    expect(h.notified).toContain(`${sl.id}:canceled`);
    expect(h.engine.size()).toBe(0);

    const tp2 = row({ kind: 'take_profit', when: 'above', triggerPrice: 110, ocoGroup: 'g2' });
    const sl2 = row({ ocoGroup: 'g2' });
    const h2 = harness([tp2, sl2], async () => {
      throw new Error('Insufficient balance');
    });
    await h2.engine.start();
    await h2.tick(111);
    expect(h2.db.get(tp2.id)).toMatchObject({ status: 'failed', message: 'Insufficient balance' });
    expect(h2.db.get(sl2.id)!.status).toBe('active');
    expect(h2.engine.size()).toBe(1);
  });

  it('does not place an order someone canceled before the price came', async () => {
    const sl = row();
    const h = harness([sl]);
    await h.engine.start();
    h.db.get(sl.id)!.status = 'canceled';
    await h.tick(80);
    expect(h.deps.place).not.toHaveBeenCalled();
    expect(h.engine.size()).toBe(0);
  });

  it('keeps a trailing stop best price and writes it at most every few seconds', async () => {
    const ts = row({ kind: 'trailing_stop', triggerPrice: null, trailPercent: 1 });
    const h = harness([ts]);
    await h.engine.start();
    h.setClock(10_000);
    await h.tick(100);
    h.setClock(11_000);
    await h.tick(101);
    h.setClock(16_000);
    await h.tick(102);
    expect(h.updates.filter(([, p]) => (p as { peakPrice?: number }).peakPrice !== undefined)).toEqual([
      [ts.id, { peakPrice: 100 }],
      [ts.id, { peakPrice: 102 }],
    ]);
    // Each write reaches the owner's pages, which draw the level from it.
    expect(h.notified).toEqual([`${ts.id}:active`, `${ts.id}:active`]);
    await h.tick(101.5);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.tick(100.9);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });
});

const STEPS = [
  { after_us: 0, percent: 10 },
  { after_us: 30_000_000, percent: 2 },
  { after_us: 60_000_000, percent: 0.5 },
];

describe('one order of a group at a time', () => {
  const pair = () => [row({ ocoGroup: 'g' }), row({ ocoGroup: 'g', kind: 'take_profit', when: 'above', triggerPrice: 110 })] as const;
  /** Placing that ends when the test says so. */
  const slow = () => {
    let end: { ok: (order: { id: string }) => void; fail: (error: Error) => void } = { ok: () => undefined, fail: () => undefined };
    return { place: () => new Promise<{ id: string }>((ok, fail) => (end = { ok, fail })), ok: () => end.ok({ id: 'o1' }), fail: () => end.fail(new Error('no')) };
  };

  it('does not send the second while the first is on its way, and cancels it after', async () => {
    const [sl, tp] = pair();
    const s = slow();
    const h = harness([sl, tp], s.place);
    await h.engine.start();
    await h.tick(89);
    await h.tick(111);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
    expect(h.db.get(tp.id)!.status).toBe('active');
    s.ok();
    await h.tick(111);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
    expect([h.db.get(sl.id)!.status, h.db.get(tp.id)!.status]).toEqual(['placed', 'canceled']);
  });

  it('fires the second on the next price when the first was refused', async () => {
    const [sl, tp] = pair();
    const s = slow();
    const h = harness([sl, tp], s.place);
    await h.engine.start();
    await h.tick(89);
    s.fail();
    await h.tick(100);
    await h.tick(111);
    expect(h.deps.place).toHaveBeenCalledTimes(2);
    s.ok();
    await h.tick(111);
    expect([h.db.get(sl.id)!.status, h.db.get(tp.id)!.status]).toEqual(['failed', 'placed']);
  });
});

describe('a stop of the server and a silent database', () => {
  afterEach(() => vi.useRealTimers());
  const at = (rows: ConditionalRow[], place?: EngineDeps['place'], hold?: EngineDeps['hold']) => {
    vi.useFakeTimers({ now: 1_000_000 });
    const h = harness(rows, place, hold, () => Date.now());
    return { ...h, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  };
  const cutOff = (over: Partial<ConditionalRow> = {}) => row({ status: 'triggered', firedAt: new Date(998_000), ...over });
  const silent = () => Promise.reject(new Error('connection refused'));

  it('finds an order that was cut off, and cancels its group', async () => {
    const sl = cutOff({ ocoGroup: 'g' });
    const tp = row({ ocoGroup: 'g', kind: 'take_profit', when: 'above', triggerPrice: 110 });
    const h = at([sl, tp]);
    vi.mocked(h.deps.find).mockResolvedValue({ id: 'ex-7' });
    await h.engine.start();
    await h.tick(111);
    await h.wait(7_900);
    expect(h.deps.find).not.toHaveBeenCalled(); // the exchange may not list it yet
    await h.wait(200);
    expect(h.db.get(sl.id)).toMatchObject({ status: 'placed', orderId: 'ex-7' });
    expect(h.db.get(tp.id)!.status).toBe('canceled');
    expect(h.deps.place).not.toHaveBeenCalled();
    expect(h.notified).toEqual([`${tp.id}:canceled`, `${sl.id}:placed`]);
  });

  it('says so when the exchange does not list it, sends nothing again, and leaves the group on guard', async () => {
    const sl = cutOff({ ocoGroup: 'g' });
    const tp = row({ ocoGroup: 'g', kind: 'take_profit', when: 'above', triggerPrice: 110 });
    const h = at([sl, tp]);
    await h.engine.start();
    await h.wait(8_100);
    expect(h.db.get(sl.id)).toMatchObject({ status: 'failed', message: expect.stringContaining('does not list it') });
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.tick(111);
    expect(h.db.get(tp.id)!.status).toBe('placed');
  });

  it('looks again while the exchange or the sign-in is away, and holds the sign-in for it', async () => {
    const held = new Set<string>();
    const sl = cutOff();
    const h = at([sl], undefined, (r) => {
      held.add(r.id);
      return () => held.delete(r.id);
    });
    vi.mocked(h.deps.find)
      .mockRejectedValueOnce(ContractError.of('TIMEOUT', 'no answer'))
      .mockRejectedValueOnce(ContractError.of('UNAUTHORIZED', 'sign in'))
      .mockResolvedValue({ id: 'ex-8' });
    await h.engine.start();
    await h.wait(8_100 + 5_000);
    expect(h.deps.find).toHaveBeenCalledTimes(2);
    expect(h.db.get(sl.id)!.status).toBe('triggered');
    expect(held.has(sl.id)).toBe(true);
    await h.wait(10_000);
    expect(h.db.get(sl.id)).toMatchObject({ status: 'placed', orderId: 'ex-8' });
    expect(held.size).toBe(0);
  });

  it('gives up at once on an answer that will not change, and after a day on the others', async () => {
    const [a, b] = [cutOff(), cutOff()];
    const h = at([a, b]);
    vi.mocked(h.deps.find).mockImplementation(async (r) => {
      throw r.id === a.id ? ContractError.of('FORBIDDEN', 'no trade access') : ContractError.of('TIMEOUT', 'no answer');
    });
    await h.engine.start();
    await h.wait(8_100);
    expect(h.db.get(a.id)).toMatchObject({ status: 'failed', message: expect.stringMatching(/could not find out.*no trade access/) });
    await h.wait(23 * 3_600_000);
    expect(h.db.get(b.id)!.status).toBe('triggered');
    await h.wait(3_600_000);
    expect(h.db.get(b.id)).toMatchObject({ status: 'failed', message: expect.stringContaining('could not find out') });
  });

  it('keeps guarding when the database does not answer the claim', async () => {
    const sl = row();
    const h = at([sl]);
    vi.spyOn(h.deps.repos, 'claim').mockImplementationOnce(silent);
    await h.engine.start();
    await h.tick(89);
    expect(h.engine.size()).toBe(1);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.wait(1_000); // the last price is checked again by itself
    expect(h.db.get(sl.id)!.status).toBe('placed');
  });

  it('settles an order whose claim went through without an answer', async () => {
    const sl = row();
    const h = at([sl]);
    vi.spyOn(h.deps.repos, 'claim').mockImplementationOnce(() => {
      Object.assign(h.db.get(sl.id)!, { status: 'triggered', firedAt: new Date() });
      return silent();
    });
    await h.engine.start();
    await h.tick(89);
    await h.wait(12_000);
    expect(h.deps.place).not.toHaveBeenCalled();
    expect(h.deps.find).toHaveBeenCalledTimes(1);
    expect(h.db.get(sl.id)!.status).toBe('failed');
    expect(h.engine.size()).toBe(0);
  });

  it('writes the result once the database answers again, and starts when it does', async () => {
    const sl = row();
    const h = at([sl]);
    vi.spyOn(h.deps.repos, 'listActive').mockImplementationOnce(silent);
    vi.spyOn(h.deps.repos, 'update').mockImplementationOnce(silent).mockImplementationOnce(silent);
    const started = h.engine.start();
    await h.wait(1_000);
    expect(await started).toBe(1);
    await h.tick(89);
    expect(h.db.get(sl.id)!.status).toBe('triggered');
    await h.wait(3_000);
    expect(h.db.get(sl.id)).toMatchObject({ status: 'placed', orderId: `o-${sl.id}` });
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });

  it('a clean stop fires nothing more and waits for the order on its way, up to a limit', async () => {
    let answer: (order: { id: string }) => void = () => undefined;
    const [a, b] = [row(), row({ triggerPrice: 80 })];
    const h = at([a, b], () => new Promise((resolve) => (answer = resolve)));
    await h.engine.start();
    const feed = h.feeds.get('binance|spot|BTC/USDT')!;
    await h.tick(89);
    let closed = false;
    void h.engine.close(8_000).then(() => (closed = true));
    feed(70);
    await h.wait(3_000);
    expect(closed).toBe(false);
    answer({ id: 'o1' });
    await h.wait(0);
    expect(closed).toBe(true);
    expect([h.db.get(a.id)!.status, h.db.get(b.id)!.status]).toEqual(['placed', 'active']);

    const c = row();
    const h2 = at([c], () => new Promise(() => undefined));
    await h2.engine.start();
    await h2.tick(89);
    const cut = h2.engine.close(8_000).then(() => 'closed');
    await h2.wait(8_000);
    expect(await cut).toBe('closed');
    expect(h2.db.get(c.id)!.status).toBe('triggered');
  });
});

describe('a distance that changes with time', () => {
  afterEach(() => vi.useRealTimers());

  /** The engine's clock and its timers run together. */
  const timed = (rows: ConditionalRow[], startMs = 0) => {
    vi.useFakeTimers({ now: startMs });
    const h = harness(rows, undefined, undefined, () => Date.now());
    return { ...h, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  };
  const stopLoss = (over: Partial<ConditionalRow> = {}) => row({ steps: STEPS, entryPrice: 100, triggerPrice: 90, ...over });

  it('a stop loss survives a 3% drop at second 10 and fires by itself at second 30', async () => {
    const sl = stopLoss();
    const h = timed([sl]);
    await h.engine.start();
    await h.wait(10_000);
    await h.tick(97);
    await h.wait(19_999);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.wait(1);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
    expect(h.db.get(sl.id)).toMatchObject({ status: 'placed', triggerPrice: 98 });
  });

  it('writes and tells each new level, and the last one stays', async () => {
    const sl = stopLoss();
    const h = timed([sl]);
    await h.engine.start();
    await h.tick(100);
    await h.wait(30_000);
    await h.wait(30_000);
    await h.wait(3_600_000);
    expect(h.updates).toEqual([
      [sl.id, { triggerPrice: 98 }],
      [sl.id, { triggerPrice: 99.5 }],
    ]);
    expect(h.notified).toEqual([sl.id + ':active', sl.id + ':active']);
    expect(vi.getTimerCount()).toBe(0);
    await h.tick(99.6);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.tick(99.5);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });

  it('a server started again between two steps goes on with the one in force', async () => {
    const h = timed([stopLoss()], 45_000);
    await h.engine.start();
    expect(h.updates).toEqual([[expect.any(String), { triggerPrice: 98 }]]);
    await h.tick(98.5);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.wait(15_000);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });

  it('a price that comes before a late timer meets the step of the clock', async () => {
    const h = timed([stopLoss()]);
    await h.engine.start();
    vi.setSystemTime(31_000); // The timer has not run yet.
    await h.tick(97);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });

  it('does not fire on an old price: it waits for the next one', async () => {
    const h = timed([stopLoss({ steps: [STEPS[0]!, { after_us: 120_000_000, percent: 2 }] })]);
    await h.engine.start();
    await h.tick(97);
    await h.wait(120_000);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.tick(97);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });

  it('a take profit of a short comes closer to the entry from below', async () => {
    const tp = stopLoss({ kind: 'take_profit', side: 'buy', when: 'below', triggerPrice: 90 });
    const h = timed([tp]);
    await h.engine.start();
    await h.tick(98.1);
    await h.wait(30_000);
    expect(h.deps.place).not.toHaveBeenCalled();
    expect(h.db.get(tp.id)?.triggerPrice).toBe(98);
    await h.tick(97.9);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });

  it('a trailing stop keeps its best price and trails closer', async () => {
    const ts = row({ kind: 'trailing_stop', triggerPrice: null, trailPercent: 10, steps: STEPS });
    const h = timed([ts]);
    await h.engine.start();
    await h.tick(200);
    await h.tick(193);
    expect(h.deps.place).not.toHaveBeenCalled();
    await h.wait(30_000);
    expect(h.updates).toContainEqual([ts.id, { trailPercent: 2, peakPrice: 200 }]);
    expect(h.deps.place).toHaveBeenCalledTimes(1);
  });

  it('a canceled order and a stopped engine wait for no step', async () => {
    const [a, b] = [stopLoss(), stopLoss()];
    const h = timed([a, b]);
    await h.engine.start();
    expect(vi.getTimerCount()).toBe(2);
    h.engine.remove(a.id);
    expect(vi.getTimerCount()).toBe(1);
    h.engine.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for a far step in parts a timer can hold', async () => {
    const day = 86_400_000;
    const h = timed([stopLoss({ steps: [STEPS[0]!, { after_us: 28 * day * 1000, percent: 2 }] })]);
    await h.engine.start();
    await h.wait(27 * day);
    expect(h.updates).toEqual([]);
    await h.wait(day);
    expect(h.updates).toHaveLength(1);
  });
});

describe('what placing an order later needs (the owner\'s sign-in)', () => {
  const holder = () => {
    const held = new Set<string>();
    return {
      held,
      hold: (r: ConditionalRow) => {
        held.add(r.id);
        return () => void held.delete(r.id);
      },
    };
  };

  it('is held from the start of an order until it was placed', async () => {
    const k = holder();
    const sl = row();
    let whilePlacing = false;
    const h = harness([sl], async (r) => {
      whilePlacing = k.held.has(r.id);
      return { id: 'o1' };
    }, k.hold);
    await h.engine.start();
    expect(k.held.has(sl.id)).toBe(true);
    await h.tick(89);
    expect(whilePlacing).toBe(true);
    expect(k.held.size).toBe(0);
  });

  it('is let go when the order fails, is canceled, or the engine stops', async () => {
    const k = holder();
    const [a, b, c, d] = [row(), row({ triggerPrice: 50 }), row({ triggerPrice: 50 }), row()];
    const h = harness([a, b, c, d], async () => Promise.reject(new Error('no')), k.hold);
    await h.engine.start();
    h.db.get(d.id)!.status = 'canceled';
    await h.tick(89);
    expect(Array.from(k.held)).toEqual([b.id, c.id]);
    h.engine.remove(b.id);
    expect(Array.from(k.held)).toEqual([c.id]);
    h.engine.stop();
    expect(k.held.size).toBe(0);
  });
});

describe('sign_in_until_ts_us of an order', () => {
  afterEach(() => {
    delete process.env.EXCHANGE_KEYS_URL;
  });

  it('is null while keys come without a sign-in, and for accounts of this server', () => {
    expect(toConditionalOrder(row()).sign_in_until_ts_us).toBeNull();
    process.env.EXCHANGE_KEYS_URL = 'https://keys.test';
    expect(toConditionalOrder(row({ ssoUserId: 'local:u1' })).sign_in_until_ts_us).toBeNull();
    expect(toConditionalOrder(row({ status: 'placed' })).sign_in_until_ts_us).toBeNull();
  });

  it('names the end of the held sign-in, or 0 when there is none', () => {
    process.env.EXCHANGE_KEYS_URL = 'https://keys.test';
    expect(toConditionalOrder(row()).sign_in_until_ts_us).toBe(0);
    const until = Math.floor(Date.now() / 1000) + 3600;
    const release = heldSignIns.hold('sso-u1');
    heldSignIns.offer('sso-u1', new UnsecuredJWT({}).setSubject('sso-u1').setExpirationTime(until).encode());
    expect(toConditionalOrder(row()).sign_in_until_ts_us).toBe(until * 1_000_000);
    release();
  });

  it('names the later of the sign-in and the order\'s own permission', () => {
    process.env.EXCHANGE_KEYS_URL = 'https://keys.test';
    const until = Math.floor(Date.now() / 1000) + 3600;
    const release = heldSignIns.hold('sso-u1');
    heldSignIns.offer('sso-u1', new UnsecuredJWT({}).setSubject('sso-u1').setExpirationTime(until).encode());
    const long = (until + 86_400) * 1_000_000;
    const short = (until - 60) * 1_000_000;
    expect(toConditionalOrder(row({ grantId: 'g', grantUntilUs: long }))).toMatchObject({ sign_in_until_ts_us: long, without_sign_in_until_ts_us: long });
    expect(toConditionalOrder(row({ grantId: 'g', grantUntilUs: short }))).toMatchObject({ sign_in_until_ts_us: until * 1_000_000, without_sign_in_until_ts_us: short });
    expect(toConditionalOrder(row({ grantUntilUs: long }))).toMatchObject({ sign_in_until_ts_us: until * 1_000_000, without_sign_in_until_ts_us: null });
    release();
    delete process.env.EXCHANGE_KEYS_URL;
    expect(toConditionalOrder(row({ grantId: 'g', grantUntilUs: long }))).toMatchObject({ sign_in_until_ts_us: null, without_sign_in_until_ts_us: null });
  });
});
