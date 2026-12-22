import { beforeAll, describe, expect, it } from 'vitest';
import { balancesSchema, exchangeAccountsSchema, type ExchangeAccount } from '@profitmaker/types/contract';

/**
 * Live test of the path an account takes: sign in at the auth service, the
 * account list through the server, balances through the server with keys it
 * fetches itself.
 *
 * It runs only on request, with PM_LIVE=1 and MM_LOGIN and MM_PASS set
 * (repo-root .env, loaded by test/setup/loadEnv.ts): an ordinary test run must
 * not sign in anywhere or depend on the network. It only reads: it never places
 * or cancels an order.
 * Secrets are read from process.env by name and never logged.
 */

const AUTH_URL = (process.env.AUTH_URL || 'https://auth.marketmaker.cc').replace(/\/$/, '');
const PM_URL = (process.env.PROFITMAKER_API_URL || 'https://profitmaker-api.marketmaker.cc').replace(/\/$/, '');
const LIVE = process.env.PM_LIVE === '1' && !!(process.env.MM_LOGIN && process.env.MM_PASS);

/** The services may be a slow link away. */
const LIVE_TIMEOUT_MS = 90_000;

let token: string | null = null;
let accounts: ExchangeAccount[] = [];

/** The bearer token from whatever shape the login endpoint returns. */
function tokenFrom(body: Record<string, unknown> | null): string | null {
  if (!body) return null;
  for (const k of ['token', 'access_token', 'accessToken', 'jwt']) {
    const v = body[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}

async function command(name: string, input: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${PM_URL}/api/v2/commands/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

describe.skipIf(!LIVE)('exchange accounts, live (PM_LIVE=1, needs MM_LOGIN and MM_PASS)', { timeout: LIVE_TIMEOUT_MS }, () => {
  beforeAll(async () => {
    try {
      const res = await fetch(`${AUTH_URL}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: process.env.MM_LOGIN, password: process.env.MM_PASS }),
      });
      if (res.ok) token = tokenFrom((await res.json().catch(() => null)) as Record<string, unknown> | null);
    } catch {
      token = null; // the auth service is out of reach: the tests below are skipped
    }
  }, LIVE_TIMEOUT_MS);

  it('signs in', (ctx) => {
    if (!token) return ctx.skip('no token: the sign-in was refused or the auth service is out of reach');
    expect(token.split('.')).toHaveLength(3);
  });

  it('lists the accounts of the owner', async (ctx) => {
    if (!token) return ctx.skip();
    const { status, body } = await command('accounts.list', {});
    expect(status).toBe(200);
    accounts = exchangeAccountsSchema.parse(body).accounts;
    expect(accounts.length).toBeGreaterThan(0);
  });

  it('reads the balances of an account, or gets the answer of its exchange', async (ctx) => {
    if (!token || accounts.length === 0) return ctx.skip();
    // One account with working keys is enough; the others may refuse this server's address.
    const answers: string[] = [];
    for (const account of accounts.slice(0, 5)) {
      const { status, body } = await command('account.balances', { account_id: account.id, exchange: account.exchange });
      expect(status, 'the sign-in is good').not.toBe(401);
      if (status === 200) {
        expect(balancesSchema.parse(body).account_id).toBe(account.id);
        return;
      }
      answers.push(`${account.exchange}: ${body?.error?.code}`);
      expect(body?.error?.code, account.exchange).not.toBe('INTERNAL');
    }
    ctx.skip(`no exchange accepted the keys (${answers.join(', ')})`);
  });
});
