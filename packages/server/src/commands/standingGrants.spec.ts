import { UnsecuredJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConditionalOrder } from '@profitmaker/types/contract';
import type { ConditionalRow } from '../db/repositories';

/**
 * A conditional order that works longer than its owner's sign-in, against a key
 * service that keeps standing grants: the grant is asked for with the page's
 * token, opens the keys once nobody is signed in, and ends with the order.
 */

const DAY_US = 86_400_000_000;
const token = new UnsecuredJWT({}).setSubject('sso-u1').setExpirationTime('1h').encode();

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async () => ({ id: 'u1', email: 'u@x', name: null }),
  getSsoContextFromRequest: async (r: Request) => ({ ssoUserId: 'sso-u1', bearer: r.headers.get('authorization')!.slice(7) }),
}));

const rows = new Map<string, ConditionalRow>();
let insertFails = false;
const conditional = {
  countActive: async () => 0,
  create: async (r: Partial<ConditionalRow>) => {
    if (insertFails) throw new Error('disk full');
    const row = { ...r, id: `c${rows.size + 1}`, status: 'active', orderId: null, message: null, createdAt: new Date(0), updatedAt: new Date(0), firedAt: null } as ConditionalRow;
    rows.set(row.id, row);
    return { ...row };
  },
  list: async () => Array.from(rows.values(), (r) => ({ ...r })),
  listActive: async () => Array.from(rows.values(), (r) => ({ ...r })).filter((r) => r.status === 'active'),
  listTriggered: async () => Array.from(rows.values(), (r) => ({ ...r })).filter((r) => r.status === 'triggered'),
  claim: async (id: string) => change(id, { status: 'triggered', firedAt: new Date() }, true),
  update: async (id: string, patch: Partial<ConditionalRow>) => change(id, patch),
  cancel: async (_user: string, id: string) => change(id, { status: 'canceled' }, true),
  cancelGroup: async (_user: string, group: string, except: string) => {
    const legs = Array.from(rows.values()).filter((r) => r.ocoGroup === group && r.id !== except && r.status === 'active');
    return legs.map((r) => ({ ...Object.assign(r, { status: 'canceled' }) }));
  },
  listSpentGrants: async (nowUs: number) => Array.from(rows.values()).filter((r) => r.grantId && r.grantUntilUs! > nowUs && r.status !== 'active'),
  forgetGrant: async (id: string) => void change(id, { grantId: null }),
};
function change(id: string, patch: Partial<ConditionalRow>, onlyActive = false): ConditionalRow | null {
  const row = rows.get(id);
  if (!row || (onlyActive && row.status !== 'active')) return null;
  return { ...Object.assign(row, patch) };
}
vi.mock('../db', () => ({ repos: { conditional } }));

const { runCommand } = await import('./routes');
const { ConditionalEngine, setConditionalEngine } = await import('../services/conditional');
const { clearCredentialCache, holdSignIn } = await import('../services/authAccounts');
const { heldSignIns } = await import('../services/heldSignIns');
const { endGrant, sweepGrants } = await import('../services/standingGrants');
const { accountRequestFor } = await import('../market/queries');

/** The key service: grants by id, and what it was asked. */
const keys = { grants: new Map<string, number>(), mode: 'on' as 'on' | 'off' | 'old' | 'down', longestUs: 90 * DAY_US, asked: [] as { path: string; body: Record<string, unknown> }[] };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
async function keyService(url: string, init: RequestInit): Promise<Response> {
  const path = url.replace('https://keys.test/api/v1/internal/', '');
  const body = JSON.parse(init.body as string) as Record<string, unknown>;
  keys.asked.push({ path, body });
  if (keys.mode === 'down') throw new TypeError('fetch failed');
  if (path === 'exchange-credentials') {
    if (body.grant_id !== undefined && body.user_token !== undefined) return answer(400, { error: 'one proof' });
    if (body.grant_id !== undefined) {
      const until = keys.grants.get(body.grant_id as string);
      if (until === undefined) return answer(403, { error: 'standing grant invalid' });
      if (until <= Date.now() * 1000) return answer(403, { error: 'standing grant expired' });
    } else if (body.user_token !== token) return answer(403, { error: 'user token invalid' });
    return answer(200, { api_key: 'K', api_secret: 'S', access_level: 'trade', read_only: false });
  }
  if (keys.mode === 'old') return answer(404, { error: 'not found' });
  if (path === 'standing-grants/revoke') return answer(200, { revoked: keys.grants.delete(body.grant_id as string) });
  if (keys.mode === 'off') return answer(403, { error: 'standing grants are turned off' });
  if (body.user_token !== token) return answer(403, { error: 'user token invalid' });
  const until = Date.now() * 1000 + Math.min(body.ttl_us as number, keys.longestUs);
  const id = `grant-${keys.grants.size + 1}-${rows.size}`;
  keys.grants.set(id, until);
  return answer(200, { grant_id: id, expires_ts_us: until });
}

let price: (p: number) => void = () => undefined;
const start = async () => {
  const engine = new ConditionalEngine({
    repos: conditional as never,
    watch: (_i, onPrice) => {
      price = onPrice;
      return () => undefined;
    },
    place: async (row) => {
      await accountRequestFor(row.ssoUserId, { account_id: row.accountId, exchange: row.exchange, market: 'spot' }, 'trade', row.grantId);
      return { id: `ex-${row.id}` };
    },
    find: async () => null,
    notify: () => undefined,
    hold: (row) => holdSignIn(row.ssoUserId),
    ended: (row) => void endGrant(conditional as never, row),
  });
  setConditionalEngine(engine);
  await engine.start();
  return engine;
};
let engine: Awaited<ReturnType<typeof start>>;

beforeAll(() => {
  vi.stubEnv('EXCHANGE_KEYS_URL', 'https://keys.test');
  vi.stubEnv('EXCHANGE_KEYS_SECRET', 'spec-secret');
  vi.stubGlobal('fetch', vi.fn(keyService));
});
beforeEach(async () => {
  engine?.stop();
  rows.clear();
  insertFails = false;
  Object.assign(keys, { mode: 'on', longestUs: 90 * DAY_US });
  keys.grants.clear();
  keys.asked.length = 0;
  vi.stubEnv('PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS', '');
  clearCredentialCache();
  engine = await start();
});
afterAll(() => {
  engine.stop();
  setConditionalEngine(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const request = () => new Request('http://x/api/v2/commands/x', { headers: { authorization: `Bearer ${token}` } });
const stop = { account_id: 'acc-1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.01, kind: 'stop_loss', when: 'below', trigger_price: 90, order_type: 'market', reduce_only: false } as const;
const set = async (over: Record<string, unknown> = {}) => (await runCommand('conditional.create', { ...stop, ...over } as never, request())).value as ConditionalOrder;
const paths = () => keys.asked.map((a) => a.path);
/** The owner signed out, and nothing of theirs is left in memory. */
const signOut = () => {
  heldSignIns.drop('sso-u1', token);
  clearCredentialCache();
  keys.asked.length = 0;
};

describe('a conditional order that works without its owner\'s sign-in', () => {
  it('asks for a grant with the page\'s token and shows until when it works, never the grant', async () => {
    const before = Date.now() * 1000;
    const order = await set({ without_sign_in_us: 7 * DAY_US });
    expect(keys.asked.at(-1)).toEqual({ path: 'standing-grants', body: { credential_id: 'acc-1', requester_user_id: 'sso-u1', ttl_us: 7 * DAY_US, user_token: token } });
    expect(order.without_sign_in_until_ts_us).toBeGreaterThanOrEqual(before + 7 * DAY_US);
    expect(order.sign_in_until_ts_us).toBe(order.without_sign_in_until_ts_us);
    expect(JSON.stringify(order)).not.toContain('grant-');
  });

  it('shows the end the key service gave when that is earlier', async () => {
    keys.longestUs = DAY_US;
    const order = await set({ without_sign_in_us: 30 * DAY_US });
    expect(order.without_sign_in_until_ts_us).toBeLessThanOrEqual(Date.now() * 1000 + DAY_US);
  });

  it('asks for none when the order is not to outlive the sign-in', async () => {
    const order = await set();
    expect(paths()).toEqual(['exchange-credentials']);
    expect(order.without_sign_in_until_ts_us).toBeNull();
  });

  it('is placed after the owner signed out, on the grant alone, which then ends', async () => {
    const order = await set({ without_sign_in_us: 7 * DAY_US });
    signOut();
    price(89);
    await vi.waitFor(() => expect(rows.get(order.id)).toMatchObject({ status: 'placed', orderId: `ex-${order.id}`, grantId: null }));
    expect(paths()).toEqual(['exchange-credentials', 'standing-grants/revoke']);
    expect(keys.asked[0]!.body).toEqual({ credential_id: 'acc-1', requester_user_id: 'sso-u1', want: 'trade', grant_id: keys.asked[1]!.body.grant_id });
    expect(keys.grants.size).toBe(0);
  });

  it('is placed after a restart of this server', async () => {
    const order = await set({ without_sign_in_us: 7 * DAY_US });
    engine.stop();
    signOut();
    engine = await start();
    expect(heldSignIns.token('sso-u1')).toBeUndefined();
    price(89);
    await vi.waitFor(() => expect(rows.get(order.id)!.status).toBe('placed'));
  });

  it('gives its permission back when it is canceled, by hand or with its group', async () => {
    const order = await set({ without_sign_in_us: 7 * DAY_US });
    const grantId = rows.get(order.id)!.grantId;
    await runCommand('conditional.cancel', { id: order.id }, request());
    await vi.waitFor(() => expect(rows.get(order.id)!.grantId).toBeNull());
    expect(keys.grants.size).toBe(0);
    signOut();
    await expect(accountRequestFor('sso-u1', { account_id: 'acc-1', exchange: 'binance', market: 'spot' }, 'trade', grantId)).rejects.toMatchObject({ body: { code: 'UNAUTHORIZED' } });

    const legs = [await set({ without_sign_in_us: DAY_US, oco_group: 'g' }), await set({ without_sign_in_us: DAY_US, oco_group: 'g', kind: 'take_profit', when: 'above', trigger_price: 110 })];
    price(120);
    await vi.waitFor(() => expect(legs.map((l) => rows.get(l.id)!.status)).toEqual(['canceled', 'placed']));
    await vi.waitFor(() => expect(keys.grants.size).toBe(0));
  });

  it('falls back to the sign-in when the grant is over', async () => {
    const order = await set({ without_sign_in_us: 7 * DAY_US });
    keys.grants.clear();
    clearCredentialCache();
    keys.asked.length = 0;
    price(89);
    await vi.waitFor(() => expect(rows.get(order.id)!.status).toBe('placed'));
    expect(keys.asked.filter((a) => a.path === 'exchange-credentials').map((a) => ('grant_id' in a.body ? 'grant' : 'token'))).toEqual(['grant', 'token']);
  });
});

describe('an order that may not outlive the sign-in', () => {
  const refused = async (over: Record<string, unknown>, body: Record<string, unknown>) => {
    await expect(set(over)).rejects.toMatchObject({ body });
    expect(rows.size).toBe(0);
  };

  it('is not set at all when the key service or the operator allows none', async () => {
    const words = 'The key service lets no order fire while its owner is signed out.';
    keys.mode = 'off';
    await refused({ without_sign_in_us: DAY_US }, { code: 'FORBIDDEN', message: words });
    keys.mode = 'old';
    await refused({ without_sign_in_us: DAY_US }, { code: 'FORBIDDEN', message: words });
    keys.mode = 'on';
    keys.asked.length = 0;
    vi.stubEnv('PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS', '0');
    await refused({ without_sign_in_us: DAY_US }, { code: 'NOT_SUPPORTED' });
    expect(paths()).not.toContain('standing-grants');
  });

  it('is not set for longer than the operator allows', async () => {
    vi.stubEnv('PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS', '30');
    await refused({ without_sign_in_us: 31 * DAY_US }, { code: 'BAD_REQUEST', message: `without_sign_in_us: at most ${30 * DAY_US} on this server (30 days)` });
    expect((await set({ without_sign_in_us: 30 * DAY_US })).without_sign_in_until_ts_us).toBeGreaterThan(0);
  });

  it('leaves no permission behind when it could not be saved', async () => {
    insertFails = true;
    await expect(set({ without_sign_in_us: DAY_US })).rejects.toThrow();
    expect(paths()).toEqual(['exchange-credentials', 'standing-grants', 'standing-grants/revoke']);
    expect(keys.grants.size).toBe(0);
  });
});

describe('a permission that could not be revoked at once', () => {
  it('stays in the order and is revoked by the sweep', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const order = await set({ without_sign_in_us: DAY_US });
    keys.mode = 'down';
    await runCommand('conditional.cancel', { id: order.id }, request());
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(warn.mock.calls[0]![0]).not.toContain(rows.get(order.id)!.grantId);
    expect(rows.get(order.id)!.grantId).not.toBeNull();
    keys.mode = 'on';
    await sweepGrants(conditional as never);
    expect(rows.get(order.id)!.grantId).toBeNull();
    expect(keys.grants.size).toBe(0);
    warn.mockRestore();
  });
});
