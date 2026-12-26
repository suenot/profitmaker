/** One database file, two servers: what one of them wrote, the other reads and changes. Runs only with CONTRACT_SERVER_CMD. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, send } from '../src/client';
import { openTarget, type ServerChoice, type Target } from '../src/server';

const FRAME = { x: 10, y: 20, width: 300.5, height: 200, z_index: 3 };

/** Everything the server keeps for alice and for the access token. */
async function everything(on: Target) {
  const { dashboards } = await run('alice', 'dashboards.list', {}, { on });
  return {
    dashboards: await Promise.all(dashboards.map(({ id }) => run('alice', 'dashboards.get', { dashboard_id: id }, { on }))),
    groups: await run('alice', 'groups.list', {}, { on }),
    settings: await run('alice', 'settings.list', {}, { on }),
    ofTheToken: await run('api', 'dashboards.list', {}, { on }),
  };
}

/** Registers a person, or signs them in; answers with their token. */
async function enter(route: 'register' | 'login', email: string, on: Target): Promise<string> {
  const res = await send('nobody', `/api/auth/${route}`, { method: 'POST', body: { email, password: 'пароль and 🔑' }, on });
  const body = (await res.json()) as { token: string };
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body.token;
}

/** Sends a command with a token of one's own. */
const as = (token: string, on: Target) => ({ on, headers: { authorization: `Bearer ${token}` } });

/** The workspace behind a token, without its ids and times. */
async function workspace(token: string, on: Target) {
  const { dashboards } = await run('nobody', 'dashboards.list', {}, as(token, on));
  const all = {
    dashboards: await Promise.all(dashboards.map(({ id }) => run('nobody', 'dashboards.get', { dashboard_id: id }, as(token, on)))),
    ...(await run('nobody', 'groups.list', {}, as(token, on))),
  };
  const plain = (key: string, value: unknown) => {
    if (key === 'group_id') return value === all.groups[0]!.id;
    return /^(id|dashboard_id|.*_ts_us)$/.test(key) ? undefined : value;
  };
  return JSON.parse(JSON.stringify(all, plain)) as unknown;
}

const ORDERS: [string, ServerChoice, ServerChoice][] = [
  ['the Bun server first', 'bun', 'under test'],
  ['the server under test first', 'under test', 'bun'],
];

describe.skipIf(!Bun.env.CONTRACT_SERVER_CMD)('one database file', () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'pm-storage-'));
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const opener =
    (name: string) =>
    async <T>(server: ServerChoice, work: (on: Target) => Promise<T>, env: Record<string, string> = {}): Promise<T> => {
      const on = await openTarget('selfhost', { server, env: { DATABASE_URL: `file:${join(folder, name)}`, ...env } });
      return work(on).finally(() => on.stop());
    };

  it.each(ORDERS)(
    'serves both servers in turn, %s',
    async (_name, first, second) => {
      const open = opener(`${first.replace(' ', '-')}.sqlite`);

      const written = await open(first, async (on) => {
        const { id: dashboard_id } = await run('alice', 'dashboards.create', { title: 'Скальпинг', is_default: true }, { on });
        const group = await run('alice', 'groups.create', { name: 'Majors', exchange: 'binance', trading_pair: 'BTC/USDT' }, { on });
        const widget = await run(
          'alice',
          'widgets.add',
          { dashboard_id, type: 'chart', position: FRAME, config: { deep: [1, 2.5, null, { on: true }] }, group_id: group.id },
          { on },
        );
        const collapsed = { is_minimized: true, position: { ...FRAME, height: 40 }, pre_collapse_position: FRAME };
        await run('alice', 'widgets.update', { widget_id: widget.id, ...collapsed }, { on });
        await run('alice', 'settings.set', { key: 'theme', value: { mode: 'dark', sizes: [1, 2] } }, { on });
        await run('api', 'dashboards.create', { title: 'Of the token' }, { on });
        return everything(on);
      });
      expect(written.dashboards[0]!.widgets).toHaveLength(1);

      const changed = await open(second, async (on) => {
        expect(await everything(on)).toEqual(written);
        const [board] = written.dashboards;
        await run('alice', 'dashboards.update', { dashboard_id: board!.id, title: 'Later' }, { on });
        await run('alice', 'widgets.duplicate', { widget_id: board!.widgets[0]!.id }, { on });
        await run('alice', 'groups.delete', { group_id: written.groups.groups[0]!.id }, { on });
        await run('alice', 'settings.set', { key: 'theme', value: 'light' }, { on });
        return everything(on);
      });
      expect(changed.dashboards[0]).toMatchObject({ title: 'Later', widgets: [{ group_id: null }, { group_id: null }] });

      await open(first, async (on) => expect(await everything(on)).toEqual(changed));
    },
    60_000,
  );

  it.each(ORDERS)(
    'knows the people who registered on the other server, %s',
    async (_name, first, second) => {
      const open = opener(`people-${first.replace(' ', '-')}.sqlite`);
      const token = await open(first, (on) => enter('register', 'Ann@example.com', on));
      const later = await open(second, async (on) => {
        expect(await workspace(token, on)).toEqual(await workspace(await enter('register', 'ben@example.com', on), on));
        return enter('login', 'ann@example.com', on);
      });
      await open(first, async (on) => {
        expect(await workspace(later, on)).toEqual(await workspace(token, on));
        await enter('login', 'ben@example.com', on);
      });
    },
    60_000,
  );

  it.each(ORDERS)(
    'keeps exchange accounts that both servers open, %s',
    async (_name, first, second) => {
      const open = opener(`keys-${first.replace(' ', '-')}.sqlite`);
      const [old, current] = ['0a'.repeat(32), Buffer.alloc(32, 7).toString('base64')];
      const keys = { source: 'db', exchange: 'okx', api_key: 'key', secret: 'секрет 🔑', password: 'pass' };
      const list = async (token: string, on: Target) => (await run('nobody', 'accounts.list', {}, as(token, on))).accounts;
      /** A change of the access seals the keys again, so the server must open them first. */
      const flip = async (token: string, on: Target) => {
        for (const { id, read_only } of await list(token, on)) {
          const changed = await run('nobody', 'accounts.update', { account_id: id, read_only: !read_only }, as(token, on));
          expect(changed.read_only).toBe(!read_only);
        }
        return list(token, on);
      };

      const { token, made } = await open(
        first,
        async (on) => {
          const token = await enter('register', 'ann@example.com', on);
          await run('nobody', 'accounts.create', { ...keys, label: 'One' }, as(token, on));
          await run('nobody', 'accounts.create', { ...keys, label: 'Two', read_only: true }, as(token, on));
          return { token, made: await list(token, on) };
        },
        { KEYS_MASTER_KEY: old },
      );
      expect(made.map((account) => [account.label, account.read_only])).toEqual([['One', false], ['Two', true]]);

      const flipped = await open(
        second,
        async (on) => {
          expect(await list(token, on)).toEqual(made);
          return flip(token, on);
        },
        { KEYS_MASTER_KEY: current, KEYS_MASTER_KEY_PREVIOUS: old },
      );
      await open(
        first,
        async (on) => {
          expect(await list(token, on)).toEqual(flipped);
          expect(await flip(token, on)).toEqual(made);
        },
        { KEYS_MASTER_KEY: current },
      );
    },
    60_000,
  );

  it.each(ORDERS)(
    'gives the accounts of the settings to their owner, %s',
    async (_name, first, second) => {
      const open = opener(`settings-${first.replace(' ', '-')}.sqlite`);
      const tokens = await open(first, async (on) => [await enter('register', 'ann@example.com', on), await enter('register', 'ben@example.com', on)]);
      const env = {
        EXCHANGE_ACCOUNTS_OWNER: 'Ann@example.com',
        EXCHANGE__OKX_MAIN__EXCHANGE: 'OKX',
        EXCHANGE__OKX_MAIN__API_KEY: 'key',
        EXCHANGE__OKX_MAIN__SECRET: 'secret',
        EXCHANGE__BYBIT__EXCHANGE: 'bybit',
        EXCHANGE__BYBIT__API_KEY: 'key',
        EXCHANGE__BYBIT__SECRET: 'secret',
        EXCHANGE__BYBIT__OWNER: 'ben@example.com',
        EXCHANGE__BYBIT__READ_ONLY: 'false',
      };
      const seen = (server: ServerChoice) =>
        open(
          server,
          (on) =>
            Promise.all(
              tokens.map(async (token) => ({
                ...(await run('nobody', 'accounts.sources', {}, as(token, on))),
                ...(await run('nobody', 'accounts.list', {}, as(token, on))),
              })),
            ),
          env,
        );
      const [ann, ben] = await seen(first);
      expect(ann!.accounts).toMatchObject([{ id: 'env:okx-main', exchange: 'okx', label: 'okx main', read_only: true, source: 'env' }]);
      expect(ben!.accounts).toMatchObject([{ id: 'env:bybit', read_only: false }]);
      expect(await seen(second)).toEqual([ann!, ben!]);
    },
    60_000,
  );
});
