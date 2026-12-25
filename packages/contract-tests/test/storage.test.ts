/** One database file, two servers: what one of them wrote, the other reads and changes. Runs only with CONTRACT_SERVER_CMD. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/client';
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

  it.each(ORDERS)(
    'serves both servers in turn, %s',
    async (_name, first, second) => {
      const env = { DATABASE_URL: `file:${join(folder, `${first.replace(' ', '-')}.sqlite`)}` };
      const open = async <T>(server: ServerChoice, work: (on: Target) => Promise<T>): Promise<T> => {
        const on = await openTarget('selfhost', { server, env });
        return work(on).finally(() => on.stop());
      };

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
});
