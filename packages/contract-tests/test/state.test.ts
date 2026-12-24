/** Dashboards, widgets, groups and settings: what is kept, who may touch it, and the event every change sends. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { refused, run, sendCommand, StreamClient } from '../src/client';

const NOWHERE = '00000000-0000-4000-8000-00000000dead';
const FRAME = { x: 10, y: 20, width: 300, height: 200, z_index: 3 };

const dashboard = (title = 'Contract') => run('alice', 'dashboards.create', { title });
const widget = (dashboard_id: string, extra: object = {}) => run('alice', 'widgets.add', { dashboard_id, type: 'chart', position: FRAME, ...extra });

describe('dashboards', () => {
  it('creates, reads, changes and deletes one', async () => {
    const made = await run('alice', 'dashboards.create', { title: 'Scalping', description: 'fast' });
    expect(made).toMatchObject({ title: 'Scalping', description: 'fast', is_default: false });
    expect(made.created_ts_us).toBeGreaterThan((Date.now() - 60_000) * 1000);
    expect((await run('alice', 'dashboards.list', {})).dashboards.map((d) => d.id)).toContain(made.id);

    const renamed = await run('alice', 'dashboards.update', { dashboard_id: made.id, title: 'Swing' });
    expect(renamed).toMatchObject({ id: made.id, title: 'Swing', description: 'fast' });
    expect(await run('alice', 'dashboards.get', { dashboard_id: made.id })).toMatchObject({ title: 'Swing', widgets: [] });

    await run('alice', 'dashboards.delete', { dashboard_id: made.id, confirm: true });
    await refused('alice', 'dashboards.get', { dashboard_id: made.id }, 'NOT_FOUND');
  });

  it('deletes only with a confirmation', async () => {
    const { id } = await dashboard();
    await refused('alice', 'dashboards.delete', { dashboard_id: id }, 'BAD_REQUEST');
    await run('alice', 'dashboards.get', { dashboard_id: id });
  });

  it('takes its widgets with it', async () => {
    const { id } = await dashboard();
    const w = await widget(id);
    await run('alice', 'dashboards.delete', { dashboard_id: id, confirm: true });
    await refused('alice', 'widgets.rename', { widget_id: w.id, title: 'x' }, 'NOT_FOUND');
  });

  it('are private to their owner', async () => {
    const { id } = await dashboard();
    expect((await run('bob', 'dashboards.list', {})).dashboards.map((d) => d.id)).not.toContain(id);
    await refused('bob', 'dashboards.get', { dashboard_id: id }, 'NOT_FOUND');
    await refused('bob', 'dashboards.update', { dashboard_id: id, title: 'mine' }, 'NOT_FOUND');
    await refused('bob', 'dashboards.delete', { dashboard_id: id, confirm: true }, 'NOT_FOUND');
    await refused('bob', 'widgets.list', { dashboard_id: id }, 'FORBIDDEN');
    await refused('bob', 'widgets.add', { dashboard_id: id, type: 'chart', position: FRAME }, 'FORBIDDEN');
  });

  it('that never were are not found, whatever the id looks like', async () => {
    await refused('alice', 'dashboards.get', { dashboard_id: NOWHERE }, 'NOT_FOUND');
    await refused('alice', 'dashboards.get', { dashboard_id: 'not-an-id' }, 'NOT_FOUND');
  });
});

describe('widgets', () => {
  let board = '';
  beforeAll(async () => {
    board = (await dashboard('Widgets')).id;
  });

  it('start with the defaults of the contract', async () => {
    expect(await widget(board)).toMatchObject({
      dashboard_id: board,
      type: 'chart',
      default_title: 'chart',
      user_title: null,
      position: FRAME,
      pre_collapse_position: null,
      config: {},
      group_id: null,
      show_group_selector: true,
      is_visible: true,
      is_minimized: false,
    });
  });

  it('move and resize without losing the rest of the frame', async () => {
    const { id } = await widget(board);
    expect((await run('alice', 'widgets.move', { widget_id: id, x: 1, y: 2 })).position).toEqual({ ...FRAME, x: 1, y: 2 });
    expect((await run('alice', 'widgets.resize', { widget_id: id, width: 640, height: 480 })).position).toEqual({ ...FRAME, x: 1, y: 2, width: 640, height: 480 });
  });

  it('take a title and give it back', async () => {
    const { id } = await widget(board);
    expect((await run('alice', 'widgets.rename', { widget_id: id, title: 'BTC' })).user_title).toBe('BTC');
    expect((await run('alice', 'widgets.rename', { widget_id: id, title: null })).user_title).toBeNull();
  });

  it('are copied next to the original, open even when it is collapsed', async () => {
    const { id } = await widget(board, { config: { timeframe: '5m' } });
    const copy = await run('alice', 'widgets.duplicate', { widget_id: id });
    expect(copy.id).not.toBe(id);
    expect(copy).toMatchObject({ config: { timeframe: '5m' }, position: { x: FRAME.x + 24, y: FRAME.y + 24, width: FRAME.width, height: FRAME.height } });

    const small = { ...FRAME, height: 30 };
    await run('alice', 'widgets.update', { widget_id: id, is_minimized: true, position: small, pre_collapse_position: FRAME });
    const open = await run('alice', 'widgets.duplicate', { widget_id: id });
    expect(open).toMatchObject({ is_minimized: false, position: { x: FRAME.x + 24, y: FRAME.y + 24, height: FRAME.height } });
  });

  it('take many frames at once, only their owner\'s, the last one for an id sent twice', async () => {
    const [a, b] = [await widget(board), await widget(board)];
    const theirs = (await run('bob', 'dashboards.create', { title: 'Bob' })).id;
    const foreign = await run('bob', 'widgets.add', { dashboard_id: theirs, type: 'trades', position: FRAME });
    const at = (x: number) => ({ ...FRAME, x });
    await run('alice', 'widgets.setFrames', {
      frames: [
        { widget_id: a.id, position: at(100) },
        { widget_id: b.id, position: at(200) },
        { widget_id: a.id, position: at(300) },
        { widget_id: foreign.id, position: at(999) },
        { widget_id: 'not-an-id', position: at(999) },
      ],
    });
    const { widgets } = await run('alice', 'widgets.list', { dashboard_id: board });
    expect(widgets.find((w) => w.id === a.id)!.position.x).toBe(300);
    expect(widgets.find((w) => w.id === b.id)!.position.x).toBe(200);
    expect((await run('bob', 'widgets.list', { dashboard_id: theirs })).widgets[0]!.position.x).toBe(FRAME.x);
    await refused('alice', 'widgets.setFrames', { frames: [] }, 'BAD_REQUEST');
  });

  it('are changed and removed only by their owner', async () => {
    const { id } = await widget(board);
    await refused('bob', 'widgets.move', { widget_id: id, x: 0, y: 0 }, 'FORBIDDEN');
    await refused('bob', 'widgets.remove', { widget_id: id }, 'FORBIDDEN');
    await run('alice', 'widgets.remove', { widget_id: id });
    await refused('alice', 'widgets.move', { widget_id: id, x: 0, y: 0 }, 'NOT_FOUND');
    await refused('alice', 'widgets.move', { widget_id: 'not-an-id', x: 0, y: 0 }, 'NOT_FOUND');
  });
});

describe('groups', () => {
  it('hold an instrument and change only the fields they are given', async () => {
    const group = await run('alice', 'groups.create', { name: 'Majors', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' });
    expect(group).toMatchObject({ name: 'Majors', color: 'transparent', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT', account: null });
    const next = await run('alice', 'groups.setContext', { group_id: group.id, trading_pair: 'ETH/USDT' });
    expect(next).toMatchObject({ name: 'Majors', exchange: 'binance', market: 'spot', trading_pair: 'ETH/USDT' });
    expect((await run('alice', 'groups.list', {})).groups.map((g) => g.id)).toContain(group.id);
  });

  it('take widgets in and let them go', async () => {
    const board = (await dashboard('Groups')).id;
    const group = await run('alice', 'groups.create', { name: 'Bound' });
    const { id } = await widget(board);
    expect((await run('alice', 'groups.assignWidget', { widget_id: id, group_id: group.id })).group_id).toBe(group.id);
    expect((await run('alice', 'widgets.update', { widget_id: id, group_id: null })).group_id).toBeNull();
    await run('alice', 'groups.assignWidget', { widget_id: id, group_id: group.id });
    await run('alice', 'groups.delete', { group_id: group.id });
    expect((await run('alice', 'widgets.list', { dashboard_id: board })).widgets[0]!.group_id).toBeNull();
  });

  it('are private to their owner', async () => {
    const group = await run('alice', 'groups.create', { name: 'Mine' });
    expect((await run('bob', 'groups.list', {})).groups.map((g) => g.id)).not.toContain(group.id);
    await refused('bob', 'groups.update', { group_id: group.id, name: 'Theirs' }, 'NOT_FOUND');
    await refused('bob', 'groups.delete', { group_id: group.id }, 'NOT_FOUND');
    await refused('alice', 'groups.update', { group_id: NOWHERE, name: 'x' }, 'NOT_FOUND');
  });
});

describe('settings', () => {
  const KEY = 'contract.sample';

  it('keep any JSON value per person', async () => {
    const value = { columns: ['price', 'amount'], depth: 25, on: true };
    await run('alice', 'settings.set', { key: KEY, value });
    expect(await run('alice', 'settings.get', { key: KEY })).toEqual({ key: KEY, value });
    expect((await run('alice', 'settings.list', {})).settings[KEY]).toEqual(value);
    expect((await run('bob', 'settings.get', { key: KEY })).value).toBeNull();
    await run('alice', 'settings.delete', { key: KEY });
    expect((await run('alice', 'settings.get', { key: KEY })).value).toBeNull();
  });

  it('refuse an empty value and a key that is a path', async () => {
    await refused('alice', 'settings.set', { key: KEY, value: null }, 'BAD_REQUEST');
    await refused('alice', 'settings.set', { key: KEY }, 'BAD_REQUEST');
    for (const key of ['', '.', '..', '__proto__', 'a/b']) await refused('alice', 'settings.set', { key, value: 1 }, 'BAD_REQUEST');
  });
});

describe('events', () => {
  let page: StreamClient;
  let other: StreamClient;
  beforeAll(async () => {
    [page, other] = await Promise.all([StreamClient.signedIn('alice'), StreamClient.signedIn('bob')]);
  });
  afterAll(() => {
    page.close();
    other.close();
  });

  it('tell every page of the owner what changed, in order, and who did it', async () => {
    const res = await sendCommand('alice', 'dashboards.create', { title: 'Live' }, { headers: { 'x-client-id': 'contract-page' } });
    const { id } = (await res.json()) as { id: string };
    const created = await page.next('state:changed', (m) => m.event.id === id);
    expect(created.event).toMatchObject({ domain: 'dashboard', action: 'created', origin: 'contract-page', data: { id, title: 'Live' } });

    await run('alice', 'dashboards.update', { dashboard_id: id, title: 'Later' });
    const updated = await page.next('state:changed', (m) => m.event.id === id && m.event.action === 'updated');
    expect(updated.event.rev).toBeGreaterThan(created.event.rev);

    await run('alice', 'dashboards.delete', { dashboard_id: id, confirm: true });
    await page.next('state:changed', (m) => m.event.id === id && m.event.action === 'deleted');
  });

  it('carry the connection of a page that changed something over its socket', async () => {
    const hello = await page.next('hello');
    const answer = await page.command('groups.create', { name: 'Over the socket' });
    expect(answer).toMatchObject({ ok: true });
    const id = (answer as { result: { id: string } }).result.id;
    const { event } = await page.next('state:changed', (m) => m.event.id === id);
    expect(event.origin).toBe(hello.connection_id);
  });

  it('never reach another person', async () => {
    const { id } = await dashboard('Secret');
    await page.next('state:changed', (m) => m.event.id === id);
    // A round trip after the event: anything sent before it has arrived.
    const ping = other.id();
    other.send({ op: 'ping', id: ping });
    await other.next('pong', (m) => m.id === ping);
    expect(JSON.stringify(other.messages)).not.toContain(id);
  });
});
