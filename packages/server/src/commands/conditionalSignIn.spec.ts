import { UnsecuredJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConditionalRow } from '../db/repositories';

/**
 * A conditional order where exchange keys come only on the user's sign-in
 * (EXCHANGE_KEYS_URL): the token of the request that set it is kept, the order
 * is placed with it later, and canceling the order forgets it.
 */

const token = new UnsecuredJWT({}).setSubject('sso-u1').setExpirationTime('1h').encode();
const untilUs = (JSON.parse(atob(token.split('.')[1]!)) as { exp: number }).exp * 1_000_000;

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async () => ({ id: 'u1', email: 'u@x', name: null }),
  getSsoContextFromRequest: async (r: Request) => ({ ssoUserId: 'sso-u1', bearer: r.headers.get('authorization')!.slice(7) }),
}));

const rows = new Map<string, ConditionalRow>();
vi.mock('../db', () => ({
  repos: {
    conditional: {
      countActive: async () => 0,
      create: async (r: Partial<ConditionalRow>) => {
        const row = { ...r, id: `c${rows.size + 1}`, status: 'active', orderId: null, message: null, createdAt: new Date(), updatedAt: new Date(0), firedAt: null } as ConditionalRow;
        rows.set(row.id, row);
        return row;
      },
      list: async () => Array.from(rows.values()),
      cancel: async (_user: string, id: string) => {
        const row = rows.get(id);
        if (row?.status !== 'active') return null;
        row.status = 'canceled';
        return row;
      },
    },
  },
}));

const { runCommand } = await import('./routes');
const { ConditionalEngine, setConditionalEngine } = await import('../services/conditional');
const { clearCredentialCache, holdSignIn } = await import('../services/authAccounts');
const { heldSignIns } = await import('../services/heldSignIns');
const { accountRequestFor } = await import('../market/queries');

const asked: { url: string; body: Record<string, unknown> }[] = [];
const engine = new ConditionalEngine({ repos: {} as never, watch: () => () => undefined, place: vi.fn(), find: async () => null, notify: () => undefined, hold: (row) => holdSignIn(row.ssoUserId) });

beforeAll(() => {
  vi.stubEnv('EXCHANGE_KEYS_URL', 'https://keys.test');
  vi.stubEnv('EXCHANGE_KEYS_SECRET', 'spec-secret');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    asked.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
    return new Response(JSON.stringify({ api_key: 'K', api_secret: 'S', access_level: 'trade', read_only: false }));
  }));
  setConditionalEngine(engine);
});
beforeEach(() => {
  asked.length = 0;
  clearCredentialCache();
});
afterAll(() => {
  setConditionalEngine(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const request = () => new Request('http://x/api/v2/commands/x', { headers: { authorization: `Bearer ${token}` } });
const at = { account_id: 'acc-1', exchange: 'binance', market: 'spot' } as const;
const stop = { ...at, symbol: 'BTC/USDT', side: 'sell', amount: 0.01, kind: 'stop_loss', when: 'below', trigger_price: 90, order_type: 'market', reduce_only: false } as const;

describe('a conditional order on a sign-in', () => {
  it('is set, shown and placed with the token of the page that set it', async () => {
    const set = (await runCommand('conditional.create', stop, request())).value as { id: string; sign_in_until_ts_us: number };
    expect(set.sign_in_until_ts_us).toBe(untilUs);
    expect(JSON.stringify(Array.from(rows.values()))).not.toContain(token);

    clearCredentialCache();
    asked.length = 0;
    const req = await accountRequestFor('sso-u1', at, 'trade');
    expect(req.config).toMatchObject({ apiKey: 'K', secret: 'S' });
    expect(asked).toEqual([{ url: 'https://keys.test/api/v1/internal/exchange-credentials', body: { credential_id: 'acc-1', requester_user_id: 'sso-u1', want: 'trade', user_token: token } }]);
  });

  it('is not placed once no sign-in is held, and the owner reads why', async () => {
    await runCommand('conditional.cancel', { id: 'c1' }, request());
    expect(heldSignIns.size()).toBe(0);
    await expect(accountRequestFor('sso-u1', at, 'trade')).rejects.toMatchObject({
      body: { code: 'UNAUTHORIZED', message: 'When the price was reached, the server had no valid sign-in of yours, so no order was sent. Set it again if you still want it.' },
    });
    expect(asked).toEqual([]);
  });
});

describe('conditional.create with steps', () => {
  const { when: _when, trigger_price: _price, ...base } = stop;
  const steps = [{ after_us: 0, percent: 10 }, { after_us: 30_000_000, percent: 2 }];

  it('starts a stop loss at its first distance from the entry, on the side it closes', async () => {
    const r = await runCommand('conditional.create', { ...base, steps, entry_price: 100 }, request());
    expect(r).toMatchObject({ value: { when: 'below', trigger_price: 90, trail_percent: null, entry_price: 100, steps } });
    const short = await runCommand('conditional.create', { ...base, side: 'buy', steps, entry_price: 100 }, request());
    expect(short).toMatchObject({ value: { when: 'above', trigger_price: 110 } });
  });

  it('starts a trailing stop at its first distance', async () => {
    const r = await runCommand('conditional.create', { ...base, kind: 'trailing_stop', steps }, request());
    expect(r).toMatchObject({ value: { when: 'below', trigger_price: null, trail_percent: 10, entry_price: null, steps } });
  });
});
