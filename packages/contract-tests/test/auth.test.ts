/** Sign-in with an email kept by the server itself. Only on a server the suite started: it makes accounts and uses up attempts. */

import { describe, expect, it } from 'bun:test';
import { apiErrorSchema } from '@profitmaker/types/contract';
import { send } from '../src/client';
import { STARTS_SERVER } from '../src/server';

const email = (name: string) => `${name}-${crypto.randomUUID()}@example.com`;
const PASSWORD = 'correct horse';

async function post(path: string, body: unknown, token?: string) {
  const res = await send('nobody', `/api/auth/${path}`, { method: 'POST', body, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, headers: res.headers, body: (await res.json()) as { error?: string; token?: string; user?: { id: string; email: string; name: string | null } } };
}

const as = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

describe.skipIf(!STARTS_SERVER)('email sign-in', () => {
  it('registers a person, keeps them signed in and lets them out', async () => {
    const address = email('Ann');
    const made = await post('register', { email: address, password: PASSWORD, name: 'Ann' });
    expect(made.status).toBe(200);
    expect(made.body.user).toMatchObject({ email: address.toLowerCase(), name: 'Ann' });
    const token = made.body.token!;

    const me = await send('nobody', '/api/auth/me', as(token));
    expect(me.status).toBe(200);
    expect(JSON.stringify(await me.json())).toContain(address.toLowerCase());

    expect((await send('nobody', '/api/auth/logout', { method: 'POST', ...as(token) })).status).toBe(200);
    expect((await send('nobody', '/api/auth/me', as(token))).status).toBe(401);
  });

  it('gives a new person one dashboard with widgets', async () => {
    const { body } = await post('register', { email: email('new'), password: PASSWORD });
    const command = async (name: string, input: unknown) => {
      const res = await send('nobody', `/api/v2/commands/${name}`, { method: 'POST', body: input, ...as(body.token!) });
      expect(res.status).toBe(200);
      return res.json();
    };
    const { dashboards } = (await command('dashboards.list', {})) as { dashboards: Array<{ id: string; is_default: boolean }> };
    expect(dashboards).toHaveLength(1);
    expect(dashboards[0]!.is_default).toBe(true);
    const { widgets } = (await command('widgets.list', { dashboard_id: dashboards[0]!.id })) as { widgets: Array<{ type: string }> };
    expect(widgets.map((w) => w.type)).toContain('chart');
  });

  it('refuses a bad email, a short password and an email that is taken', async () => {
    const address = email('taken');
    expect((await post('register', { email: 'nobody', password: PASSWORD })).status).toBe(400);
    expect((await post('register', { email: address, password: '12345' })).status).toBe(400);
    expect((await post('register', { email: address, password: PASSWORD })).status).toBe(200);
    expect((await post('register', { email: address.toUpperCase(), password: PASSWORD })).status).toBe(409);
  });

  it('signs in with the right password, whatever the case of the email, and says the same for a wrong one and an unknown email', async () => {
    const address = email('back');
    await post('register', { email: address, password: PASSWORD });
    const back = await post('login', { email: address.toUpperCase(), password: PASSWORD });
    expect(back.status).toBe(200);
    expect(back.body.token).toBeString();
    const wrong = await post('login', { email: address, password: 'wrong' });
    const unknown = await post('login', { email: email('unknown'), password: 'wrong' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('locks an email after ten wrong passwords, also for the right one, and no other email', async () => {
    const [address, other] = [email('locked'), email('free')];
    for (const e of [address, other]) await post('register', { email: e, password: PASSWORD });
    for (let i = 0; i < 10; i++) expect((await post('login', { email: address, password: 'wrong' })).status).toBe(401);
    const locked = await post('login', { email: address, password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await post('login', { email: other, password: PASSWORD })).status).toBe(200);
  }, 60_000);

  it('counts attempts that come at the same time', async () => {
    const address = email('burst');
    const all = await Promise.all(Array.from({ length: 15 }, () => post('login', { email: address, password: 'wrong' })));
    expect(all.filter(({ status }) => status === 401)).toHaveLength(10);
    expect(all.filter(({ status }) => status === 429)).toHaveLength(5);
  }, 60_000);

  it('gives a session of its own no exchange accounts of the central service', async () => {
    const { body } = await post('register', { email: email('plain'), password: PASSWORD });
    const res = await send('nobody', '/api/v2/account/balances?account_id=x&exchange=binance', as(body.token!));
    expect(res.status).toBeGreaterThanOrEqual(400);
    apiErrorSchema.parse(await res.json());
  });
});
