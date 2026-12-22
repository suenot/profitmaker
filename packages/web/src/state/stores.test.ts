import { describe, expect, it } from 'vitest';
import { createMemo, createRoot, flush } from 'solid-js';
import type { DashboardWithWidgets, Group, Widget } from '@profitmaker/types/contract';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { asUs } from '../lib/time';
import { normalizeServerUrl, sanitizeFetch } from './connection';
import { mergeBindings } from './hotkeys';
import { MAX_NOTIFICATIONS } from './notifications';
import { createStores } from './stores';
import { initState } from './index';

const T = asUs(1_766_000_000_000_000);
const widget = (id: string, dashboard_id: string, x = 0): Widget => ({
  id, dashboard_id, type: 'chart', default_title: 'Chart', user_title: null,
  position: { x, y: 0, width: 300, height: 200, z_index: 1 }, pre_collapse_position: null, config: {},
  group_id: null, show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T,
});
const dashboard = (id: string, widgets: Widget[] = [], is_default = false): DashboardWithWidgets => ({
  id, title: id.toUpperCase(), description: null, is_default, layout: {}, created_ts_us: T, updated_ts_us: T, widgets,
});
const group = (id: string, color = '#F44336'): Group => ({
  id, name: id, color, trading_pair: null, account: null, exchange: null, market: null, description: null, created_ts_us: T, updated_ts_us: T,
});

function setup() {
  const host = createDocHost({ backend: memoryBackend(), delayMs: 1 });
  return { host, ...createStores(host) };
}

describe('workspace', () => {
  it('switches tabs only to a dashboard that exists, deciding inside the draft', () => {
    const { workspace } = setup();
    workspace.setAll([dashboard('a'), dashboard('b', [], true)]);
    workspace.setActive('a'); // same tick as setAll: the draft already has 'a'
    flush();
    expect(workspace.state.active_dashboard_id).toBe('a');
    workspace.setActive('nope');
    flush();
    expect(workspace.state.active_dashboard_id).toBe('a');
  });

  it('keeps the tab on screen when the server list arrives, else takes the default', () => {
    const { workspace } = setup();
    workspace.setAll([dashboard('a'), dashboard('b')]);
    workspace.setActive('b');
    workspace.setAll([dashboard('a'), dashboard('b'), dashboard('c')]);
    flush();
    expect(workspace.state.active_dashboard_id).toBe('b');
    workspace.setAll([dashboard('a'), dashboard('c', [], true)]);
    flush();
    expect(workspace.state.active_dashboard_id).toBe('c');
  });

  it('writes frames as leaves: a widget whose frame did not change keeps its readers quiet', () => {
    const { workspace } = setup();
    workspace.setAll([dashboard('a', [widget('w1', 'a'), widget('w2', 'a', 400)])]);
    flush();
    let runs = 0;
    const dispose = createRoot((d) => {
      createMemo(() => {
        runs++;
        return workspace.widget('w2')?.position.x;
      });
      return d;
    });
    flush();
    const before = runs;
    workspace.setFrames([{ widget_id: 'w1', position: { x: 10, y: 20, width: 250, height: 150, z_index: 5 } }]);
    flush();
    expect(workspace.widget('w1')?.position).toEqual({ x: 10, y: 20, width: 250, height: 150, z_index: 5 });
    expect(runs).toBe(before);
    dispose();
  });

  it('raises a widget on its latest frame, in the same tick as a move', () => {
    const { workspace } = setup();
    workspace.setAll([dashboard('a', [widget('w1', 'a'), { ...widget('w2', 'a', 400), position: { x: 400, y: 0, width: 300, height: 200, z_index: 4 } }])]);
    workspace.setFrames([{ widget_id: 'w1', position: { x: 20, y: 20, width: 300, height: 200, z_index: 1 } }]);
    expect(workspace.raise('w1')).toEqual({ x: 20, y: 20, width: 300, height: 200, z_index: 5 });
    expect(workspace.raise('w1')).toBeNull();
    flush();
    expect(workspace.widget('w1')?.position.z_index).toBe(5);
  });

  it('upserts, patches, renames and removes widgets and dashboards', () => {
    const { workspace } = setup();
    workspace.setAll([dashboard('local-d', [widget('local-w', 'local-d')])]);
    workspace.renameDashboard('local-d', 'd1');
    workspace.renameWidget('local-w', 'w1');
    flush();
    expect(workspace.state.active_dashboard_id).toBe('d1');
    expect(workspace.widget('w1')?.dashboard_id).toBe('d1');
    expect(workspace.patchWidget('w1', (w) => { w.user_title = 'BTC'; })).toBe(true);
    expect(workspace.patchWidget('missing', () => undefined)).toBe(false);
    workspace.upsertWidget({ ...widget('w2', 'd1'), type: 'trades' });
    workspace.upsertDashboard({ ...dashboard('d1'), title: 'Main' });
    flush();
    expect(workspace.active()?.title).toBe('Main');
    expect(workspace.active()?.widgets.map((w) => [w.id, w.user_title])).toEqual([['w1', 'BTC'], ['w2', null]]);
    workspace.removeWidget('w1');
    workspace.removeDashboard('d1');
    flush();
    expect(workspace.state).toEqual({ dashboards: [], active_dashboard_id: null });
  });
});

describe('groups', () => {
  it('falls back to the transparent group when the selected one goes', () => {
    const { groups } = setup();
    groups.setAll([group('t', 'transparent'), group('red')]);
    groups.select('red');
    flush();
    expect(groups.state.selected_group_id).toBe('red');
    groups.remove('red');
    flush();
    expect(groups.state.selected_group_id).toBe('t');
    expect(groups.transparent()?.id).toBe('t');
  });

  it('gives a widget its own group, else the selected one, else the transparent one', () => {
    const { groups } = setup();
    groups.setAll([group('t', 'transparent'), group('red'), group('blue')]);
    flush();
    expect(groups.of({ group_id: 'red' })?.id).toBe('red');
    expect(groups.of({ group_id: null })?.id).toBe('t');
    expect(groups.of({ group_id: 'gone' })?.id).toBe('t');
    groups.select('blue');
    flush();
    expect(groups.of({ group_id: null })?.id).toBe('blue');
  });
});

describe('hotkeys', () => {
  it('takes a key from the action that had it', () => {
    const { hotkeys } = setup();
    expect(hotkeys.setBinding('sellMarket', 'T')).toBe('buyMarket');
    flush();
    expect(hotkeys.state.bindings.buyMarket).toBeNull();
    expect(hotkeys.state.bindings.sellMarket).toBe('T');
  });

  it('gives a new action its default key unless a saved binding uses it', () => {
    // Saved before 'recenter' existed, with Shift taken by another action.
    const merged = mergeBindings({ buyMarket: 'Shift', sellMarket: 'Y', closePosition: null });
    expect(merged.buyMarket).toBe('Shift');
    expect(merged.closePosition).toBeNull();
    expect(merged.recenter).toBeNull();
    expect(merged.cancelAll).toBe('Space');
  });
});

describe('notifications', () => {
  it('keeps the newest hundred and counts the unread ones', () => {
    const { notifications } = setup();
    const seen: string[] = [];
    notifications.onAdd((n) => seen.push(n.title));
    for (let i = 0; i < MAX_NOTIFICATIONS + 5; i++) notifications.add({ type: 'info', title: String(i) });
    flush();
    expect(notifications.state.items).toHaveLength(MAX_NOTIFICATIONS);
    expect(notifications.state.items[0]?.title).toBe(String(MAX_NOTIFICATIONS + 4));
    expect(notifications.unreadCount()).toBe(MAX_NOTIFICATIONS);
    expect(seen).toHaveLength(MAX_NOTIFICATIONS + 5);
    notifications.markRead(notifications.state.items[0]!.id);
    flush();
    expect(notifications.unreadCount()).toBe(MAX_NOTIFICATIONS - 1);
    notifications.markAllRead();
    flush();
    expect(notifications.unreadCount()).toBe(0);
  });
});

describe('connection', () => {
  it('merges two fetch changes made in one tick', () => {
    const { connection } = setup();
    connection.setFetch({ method: 'rest' });
    connection.setFetch({ rest_intervals_ms: { trades: 2500 } });
    flush();
    expect(connection.state.fetch).toEqual({
      method: 'rest',
      provider: null,
      rest_intervals_ms: { trades: 2500, candles: 5000, orderbook: 500, balance: 30_000, ticker: 600_000 },
    });
  });

  it('keeps the provider of live data until another one or the automatic pick is chosen', () => {
    const { connection } = setup();
    connection.setFetch({ provider: 'stream' });
    connection.setFetch({ method: 'rest' });
    flush();
    expect(connection.state.fetch).toMatchObject({ method: 'rest', provider: 'stream' });
    connection.setFetch({ provider: null });
    flush();
    expect(connection.state.fetch.provider).toBeNull();
    expect([' stream ', '', 7, undefined].map((provider) => sanitizeFetch({ provider }).provider)).toEqual(['stream', null, null, null]);
  });

  it('accepts http(s) server URLs only and keeps poll intervals sane', () => {
    expect(normalizeServerUrl(' https://api.example.com/ ')).toBe('https://api.example.com');
    expect(normalizeServerUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeServerUrl('')).toBeNull();
    expect(sanitizeFetch({ method: 'rest', rest_intervals_ms: { trades: 5, candles: 2000 } })).toEqual({
      method: 'rest',
      provider: null,
      rest_intervals_ms: { trades: 1000, candles: 2000, orderbook: 500, balance: 30_000, ticker: 600_000 },
    });
  });
});

describe('user settings (parity fix 1)', () => {
  it('knows the off-lists from the saved copy before the server answers, for its owner only', async () => {
    const backend = memoryBackend();
    const first = await initState({ backend, storage: null });
    first.stores.userSettings.setAll('user-1', { 'builtinWidgets.disabled': ['heatmap', 'footprint'], 'modules.disabled': ['listing'] }, 'sso:user-1');
    await first.host.flush();
    first.host.dispose();

    // Next start: nothing asked from the server yet.
    const next = await initState({ backend, storage: null });
    expect(next.stores.userSettings.ownerAtStart('sso:user-1')).toBe('user-1');
    expect(next.stores.userSettings.ownerAtStart('sso:someone-else')).toBeNull();
    expect(next.stores.userSettings.state.identity).toBe('sso:user-1');
    expect(next.stores.userSettings.builtinOff('user-1')).toEqual(['heatmap', 'footprint']);
    expect(next.stores.userSettings.modulesOff('user-1')).toEqual(['listing']);
    expect(next.stores.userSettings.builtinOff('user-2')).toEqual([]);
    expect(next.stores.userSettings.builtinOff(null)).toEqual([]);

    expect(next.stores.userSettings.ownerAtStart(null)).toBeNull();

    next.stores.userSettings.set('user-2', 'builtinWidgets.disabled', ['dom']);
    flush();
    expect(next.stores.userSettings.ownerAtStart('sso:user-1')).toBeNull();
    flush();
    expect(next.stores.userSettings.builtinOff('user-1')).toEqual([]);
    expect(next.stores.userSettings.builtinOff('user-2')).toEqual(['dom']);
    next.host.dispose();
  });
});
