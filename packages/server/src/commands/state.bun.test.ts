import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import type { Dashboard, Group, Widget } from '@profitmaker/types/contract';

/**
 * The state commands (dashboards, widgets, groups, settings) against a real
 * database: SQLite in memory with the committed migrations, two signed-in users.
 */
process.env.DATABASE_URL = 'file::memory:';

const { repos } = await import('../db');
const { createSession } = await import('../services/auth');
const { setStateEventsV2 } = await import('../services/stateEvents');
const { runCommand } = await import('./routes');

type Event = { user: string; domain: string; action: string; id: string; origin?: string };
let events: Event[] = [];
let ann = '';
let bob = '';
const ids: Record<string, string> = {};

const run = async <T>(token: string, name: string, input: unknown = {}, headers: Record<string, string> = {}): Promise<T> =>
  (await runCommand(name, input, new Request('http://x/api/v2/commands/x', { headers: { authorization: `Bearer ${token}`, ...headers } }))).value as T;

/** The error code and message of a refused command. */
const refusal = async (token: string, name: string, input: unknown): Promise<{ code: string; message: string }> => {
  try {
    await run(token, name, input);
  } catch (err) {
    const { code, message } = (err as { body: { code: string; message: string } }).body;
    return { code, message };
  }
  throw new Error(`${name} was not refused`);
};

const FRAME = { x: 10, y: 20, width: 300, height: 200, z_index: 3 };
const NOBODY = '99999999-9999-4999-8999-999999999999';

const newDashboard = (token: string, title = 'Desk') => run<Dashboard>(token, 'dashboards.create', { title });
const newWidget = (token: string, dashboardId: string, extra: object = {}) =>
  run<Widget>(token, 'widgets.add', { dashboard_id: dashboardId, type: 'chart', position: FRAME, ...extra });

beforeAll(async () => {
  for (const name of ['ann', 'bob']) {
    const user = await repos.users.createIfAbsent({ email: `${name}@example.com`, passwordHash: 'x', name, ssoUserId: null });
    ids[name] = user!.id;
    const token = await createSession(user!.id);
    if (name === 'ann') ann = token;
    else bob = token;
  }
  setStateEventsV2((user, e) => events.push({ user, domain: e.domain, action: e.action, id: e.id, ...(e.origin ? { origin: e.origin } : {}) }));
});

afterEach(() => {
  events = [];
});

describe('dashboards', () => {
  it('create, read, change and delete, telling the open pages each time', async () => {
    const made = await run<Dashboard>(ann, 'dashboards.create', { title: 'Main', is_default: true }, { 'x-client-id': 'page-1' });
    expect(made).toMatchObject({ title: 'Main', description: null, is_default: true, layout: {} });
    expect(events).toEqual([{ user: ids.ann!, domain: 'dashboard', action: 'created', id: made.id, origin: 'page-1' }]);
    expect((await run<{ dashboards: Dashboard[] }>(ann, 'dashboards.list')).dashboards.map((d) => d.id)).toContain(made.id);

    const renamed = await run<Dashboard>(ann, 'dashboards.update', { dashboard_id: made.id, title: 'Scalping' });
    expect(renamed).toMatchObject({ id: made.id, title: 'Scalping', is_default: true });
    const widget = await newWidget(ann, made.id);
    const full = await run<{ title: string; widgets: Widget[] }>(ann, 'dashboards.get', { dashboard_id: made.id });
    expect(full).toMatchObject({ title: 'Scalping', widgets: [{ id: widget.id, dashboard_id: made.id }] });

    expect(await run<{ deleted: string }>(ann, 'dashboards.delete', { dashboard_id: made.id, confirm: true })).toEqual({ deleted: made.id });
    expect(events.at(-1)).toEqual({ user: ids.ann!, domain: 'dashboard', action: 'deleted', id: made.id });
    expect(await refusal(ann, 'dashboards.get', { dashboard_id: made.id })).toEqual({ code: 'NOT_FOUND', message: 'Dashboard not found' });
  });

  it("another user's dashboard does not exist for you", async () => {
    const theirs = await newDashboard(bob);
    events = [];
    const input = { dashboard_id: theirs.id };
    for (const [name, extra] of [['dashboards.get', {}], ['dashboards.update', { title: 'stolen' }], ['dashboards.delete', { confirm: true }]] as const) {
      expect(await refusal(ann, name, { ...input, ...extra })).toEqual({ code: 'NOT_FOUND', message: 'Dashboard not found' });
    }
    expect(await refusal(ann, 'widgets.list', input)).toEqual({ code: 'FORBIDDEN', message: 'Not your dashboard' });
    expect(await refusal(ann, 'widgets.add', { ...input, type: 'chart', position: FRAME })).toEqual({ code: 'FORBIDDEN', message: 'Not your dashboard' });
    expect(events).toEqual([]);
    expect((await run<Dashboard>(bob, 'dashboards.get', input)).title).toBe('Desk');
  });

  it('an id that is no UUID is refused before the database sees it', async () => {
    expect((await refusal(ann, 'dashboards.get', { dashboard_id: 'main' })).code).toBe('NOT_FOUND');
    expect((await refusal(ann, 'widgets.move', { widget_id: 'w1', x: 1, y: 1 })).code).toBe('NOT_FOUND');
    expect((await refusal(ann, 'groups.delete', { group_id: 'g1' })).code).toBe('NOT_FOUND');
  });
});

describe('widgets', () => {
  it('a new widget gets its defaults, and move and resize keep the rest of the frame', async () => {
    const d = await newDashboard(ann);
    const w = await newWidget(ann, d.id);
    expect(w).toMatchObject({
      type: 'chart', default_title: 'chart', user_title: null, position: FRAME, pre_collapse_position: null, config: {},
      group_id: null, show_group_selector: true, is_visible: true, is_minimized: false,
    });
    expect((await run<Widget>(ann, 'widgets.move', { widget_id: w.id, x: 50, y: 60 })).position).toEqual({ ...FRAME, x: 50, y: 60 });
    expect((await run<Widget>(ann, 'widgets.resize', { widget_id: w.id, width: 400, height: 250 })).position).toEqual({
      ...FRAME, x: 50, y: 60, width: 400, height: 250,
    });
    expect(events.map((e) => e.action)).toEqual(['created', 'created', 'updated', 'updated']);
  });

  it('null clears the title, the group and the restore frame (#205)', async () => {
    const d = await newDashboard(ann);
    const g = await run<Group>(ann, 'groups.create', { name: 'G' });
    const w = await newWidget(ann, d.id, { user_title: 'Mine', group_id: g.id });
    expect(w).toMatchObject({ user_title: 'Mine', group_id: g.id });
    const collapsed = await run<Widget>(ann, 'widgets.update', { widget_id: w.id, is_minimized: true, pre_collapse_position: FRAME });
    expect(collapsed).toMatchObject({ is_minimized: true, pre_collapse_position: FRAME });
    const cleared = await run<Widget>(ann, 'widgets.update', {
      widget_id: w.id, user_title: null, group_id: null, is_minimized: false, position: { ...FRAME, z_index: 7 }, pre_collapse_position: null,
    });
    expect(cleared).toMatchObject({ user_title: null, group_id: null, is_minimized: false, position: { ...FRAME, z_index: 7 }, pre_collapse_position: null });
    expect((await run<Widget>(ann, 'groups.assignWidget', { widget_id: w.id, group_id: g.id })).group_id).toBe(g.id);
    expect((await run<Widget>(ann, 'widgets.rename', { widget_id: w.id, title: 'BTC' })).user_title).toBe('BTC');
  });

  it('a copy of a collapsed widget takes the frame it had before, not its strip slot', async () => {
    const d = await newDashboard(ann);
    const w = await newWidget(ann, d.id, { user_title: 'Mine', config: { tf: '5m' } });
    await run(ann, 'widgets.update', { widget_id: w.id, is_minimized: true, position: { x: 0, y: 860, width: 200, height: 40 }, pre_collapse_position: FRAME });
    const copy = await run<Widget>(ann, 'widgets.duplicate', { widget_id: w.id });
    expect(copy.id).not.toBe(w.id);
    expect(copy).toMatchObject({ dashboard_id: d.id, user_title: 'Mine', config: { tf: '5m' }, is_minimized: false, position: { ...FRAME, x: 34, y: 44 } });
  });

  it('setFrames writes your widgets, skips the others and lets the last frame win (#95)', async () => {
    const mine = await newDashboard(ann);
    const theirs = await newDashboard(bob);
    const [a, b, foreign] = [await newWidget(ann, mine.id), await newWidget(ann, mine.id), await newWidget(bob, theirs.id)];
    events = [];
    const at = (x: number) => ({ x, y: 0, width: 250, height: 150 });
    const { widgets } = await run<{ widgets: Widget[] }>(ann, 'widgets.setFrames', {
      frames: [
        { widget_id: a.id, position: at(1) },
        { widget_id: foreign.id, position: at(2) },
        { widget_id: b.id, position: at(3) },
        { widget_id: a.id.toUpperCase(), position: at(4) },
        { widget_id: 'not-a-uuid', position: at(5) },
      ],
    });
    expect(Object.fromEntries(widgets.map((w) => [w.id, w.position.x]))).toEqual({ [a.id]: 4, [b.id]: 3 });
    expect(events.map((e) => e.id).sort()).toEqual([a.id, b.id].sort());
    expect((await run<{ widgets: Widget[] }>(bob, 'widgets.list', { dashboard_id: theirs.id })).widgets[0]!.position).toEqual(FRAME);
    expect(await run(ann, 'widgets.setFrames', { frames: [{ widget_id: foreign.id, position: at(9) }] })).toEqual({ widgets: [] });
  });

  it("another user's widget is refused, and so is one that is gone", async () => {
    const theirs = await newWidget(bob, (await newDashboard(bob)).id);
    events = [];
    const input = { widget_id: theirs.id };
    for (const [name, extra] of [
      ['widgets.update', { is_visible: false }], ['widgets.move', { x: 1, y: 1 }], ['widgets.duplicate', {}], ['widgets.rename', { title: 'x' }], ['widgets.remove', {}],
    ] as const) {
      expect(await refusal(ann, name, { ...input, ...extra })).toEqual({ code: 'FORBIDDEN', message: 'Not your widget' });
    }
    expect(events).toEqual([]);
    expect(await run<{ deleted: string }>(bob, 'widgets.remove', input)).toEqual({ deleted: theirs.id });
    expect(events).toEqual([{ user: ids.bob!, domain: 'widget', action: 'deleted', id: theirs.id }]);
    expect(await refusal(bob, 'widgets.remove', input)).toEqual({ code: 'NOT_FOUND', message: 'Widget not found' });
    expect(await refusal(bob, 'widgets.move', { widget_id: NOBODY, x: 1, y: 1 })).toEqual({ code: 'NOT_FOUND', message: 'Widget not found' });
  });
});

describe('groups', () => {
  it('create, retarget, clear and delete', async () => {
    const g = await run<Group>(ann, 'groups.create', { name: 'Old', trading_pair: 'BTC/USDT', exchange: 'binance', market: 'spot', description: 'x' });
    expect(g).toMatchObject({ name: 'Old', color: 'transparent', trading_pair: 'BTC/USDT', exchange: 'binance', market: 'spot', account: null });
    expect(await run<Group>(ann, 'groups.update', { group_id: g.id, name: 'Scalp', color: '#F44336', description: null })).toMatchObject({
      name: 'Scalp', color: '#F44336', description: null, trading_pair: 'BTC/USDT',
    });
    expect(await run<Group>(ann, 'groups.setContext', { group_id: g.id, trading_pair: 'ETH/USDT', market: null })).toMatchObject({
      name: 'Scalp', trading_pair: 'ETH/USDT', exchange: 'binance', market: null,
    });
    expect((await run<{ groups: Group[] }>(ann, 'groups.list')).groups.map((x) => x.id)).toContain(g.id);
    expect(await run<{ deleted: string }>(ann, 'groups.delete', { group_id: g.id })).toEqual({ deleted: g.id });
    expect(events.map((e) => `${e.domain} ${e.action}`)).toEqual(['group created', 'group updated', 'group updated', 'group deleted']);
  });

  it("another user's group does not exist for you", async () => {
    const theirs = await run<Group>(bob, 'groups.create', { name: 'B' });
    expect(await refusal(ann, 'groups.update', { group_id: theirs.id, name: 'stolen' })).toEqual({ code: 'NOT_FOUND', message: 'Group not found' });
    expect(await refusal(ann, 'groups.delete', { group_id: theirs.id })).toEqual({ code: 'NOT_FOUND', message: 'Group not found' });
    expect((await run<{ groups: Group[] }>(ann, 'groups.list')).groups.map((x) => x.id)).not.toContain(theirs.id);
  });
});

describe('settings', () => {
  it('read, write and delete one key, each user their own', async () => {
    expect(await run(ann, 'settings.get', { key: 'theme' })).toEqual({ key: 'theme', value: null });
    expect(await run(ann, 'settings.set', { key: 'theme', value: 'dark' })).toEqual({ key: 'theme', value: 'dark' });
    expect(await run(ann, 'settings.set', { key: 'theme', value: 'light' })).toEqual({ key: 'theme', value: 'light' });
    expect(events.map((e) => `${e.action} ${e.id}`)).toEqual(['created theme', 'updated theme']);
    expect(await run(ann, 'settings.list')).toEqual({ settings: { theme: 'light' } });
    expect(await run(bob, 'settings.list')).toEqual({ settings: {} });
    expect(await run(ann, 'settings.delete', { key: 'theme' })).toEqual({ deleted: 'theme' });
    expect(events.at(-1)).toMatchObject({ action: 'deleted', id: 'theme' });
    expect(await run(ann, 'settings.get', { key: 'theme' })).toEqual({ key: 'theme', value: null });
  });

  it('a setting with a default answers it until it is set', async () => {
    expect(await run(ann, 'settings.get', { key: 'modules.disabled' })).toEqual({ key: 'modules.disabled', value: [] });
    await run(ann, 'settings.set', { key: 'modules.disabled', value: ['listing'] });
    expect(await run(ann, 'settings.get', { key: 'modules.disabled' })).toEqual({ key: 'modules.disabled', value: ['listing'] });
  });

  it('refuses a bad key and a value of null', async () => {
    for (const key of ['.', '..', '__proto__', 'a/b', '']) expect((await refusal(ann, 'settings.get', { key })).code).toBe('BAD_REQUEST');
    expect((await refusal(ann, 'settings.set', { key: 'theme' })).code).toBe('BAD_REQUEST');
    expect((await refusal(ann, 'settings.set', { key: 'theme', value: null })).code).toBe('BAD_REQUEST');
  });
});
