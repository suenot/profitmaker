import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush } from 'solid-js';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { createStream } from '../server/stream';
import { LEGACY_BACKFILL_FLAG, SYNC_IMPORTED_FLAG, type LegacyPatch } from '../state/legacy';
import { createStores } from '../state/stores';
import { FakeServer } from '../test/fakeServer';
import { createBus } from './bus';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const T = 1 as never;
let stops: Array<() => void> = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
});

async function setup(seed?: (server: FakeServer) => void, opts: { token?: string; identity?: (token: string | undefined) => string | null; legacyPatches?: () => ReadonlyMap<string, readonly LegacyPatch[]> } = {}) {
  const server = new FakeServer();
  seed?.(server);
  const backend = memoryBackend();
  const host = createDocHost({ backend, delayMs: 1 });
  const stores = createStores(host);
  const stream = createStream({ url: () => 'wss://x/api/v2/stream', token: () => opts.token ?? 'good', WebSocketImpl: server.WebSocket, tokenCheckMs: 1_000_000 });
  const notes: string[] = [];
  const bus = createBus({
    stream,
    stores,
    backend,
    target: { baseUrl: () => 'https://server.test', token: () => 'good' },
    ownOrigins: () => [stream.connectionId() ?? ''],
    notify: (t) => notes.push(t),
    framesDelayMs: 5,
    ...(opts.identity ? { identity: opts.identity } : {}),
    ...(opts.legacyPatches ? { legacyPatches: opts.legacyPatches } : {}),
  });
  bus.start();
  stops.push(() => { bus.stop(); stream.stop(); host.dispose(); });
  return { server, backend, host, stores, stream, bus, notes, start: async () => { stream.start(); await tick(15); flush(); } };
}

function seedWorkspace(server: FakeServer) {
  server.dashboards.push({ id: 'd1', title: 'Main', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T });
  server.widgets.push({
    id: 'w1', dashboard_id: 'd1', type: 'chart', default_title: 'Chart', user_title: null,
    position: { x: 0, y: 0, width: 300, height: 200, z_index: 1 }, pre_collapse_position: null, config: {},
    group_id: null, show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T,
  });
  server.groups.push({ id: 'g1', name: 'Transparent', color: 'transparent', trading_pair: 'BTC/USDT', account: null, exchange: 'binance', market: 'spot', description: null, created_ts_us: T, updated_ts_us: T });
  server.settings['builtinWidgets.disabled'] = ['heatmap'];
}

describe('command bus', () => {
  it('backfills the React per-widget settings into the server widgets once, never over a server value (#274)', async () => {
    const patches = new Map<string, LegacyPatch[]>([
      ['w1', [{ type: 'chart', patch: { indicators: ['ema', 'rsi'], timeframe: '4h' } }, { type: 'orderForm', patch: { confirm: true } }]],
      ['gone', [{ type: 'chart', patch: { indicators: ['macd'] } }]],
    ]);
    const { server, backend, start, stores, bus } = await setup(
      (s) => {
        seedWorkspace(s);
        s.widgets[0]!.config = { timeframe: '1h' };
      },
      { legacyPatches: () => patches },
    );
    await start();
    await tick(30);
    flush();
    expect(server.widgets[0]!.config).toEqual({ timeframe: '1h', indicators: ['ema', 'rsi'] });
    expect(stores.workspace.state.dashboards[0]!.widgets[0]!.config).toEqual({ timeframe: '1h', indicators: ['ema', 'rsi'] });
    expect(await backend.getMeta(`${LEGACY_BACKFILL_FLAG}:u1`)).toMatchObject({ widgets: 1 });
    // A later change on the server is not undone by another load.
    server.widgets[0]!.config = { timeframe: '1h', indicators: [] };
    patches.set('w1', [{ type: 'chart', patch: { indicators: ['ema'], style: 'line' } }]);
    await bus.hydrate();
    await tick(30);
    expect(server.widgets[0]!.config).toEqual({ timeframe: '1h', indicators: [] });
  });

  it('loads the server state when the stream signs in (server wins)', async () => {
    const { stores, start, bus } = await setup(seedWorkspace);
    stores.workspace.setAll([{ id: 'old', title: 'Local', description: null, is_default: false, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [] }]);
    expect(bus.synced()).toBe(false);
    await start();
    await tick(10);
    flush();
    expect(bus.synced()).toBe(true);
    expect(stores.workspace.state.dashboards.map((d) => d.id)).toEqual(['d1']);
    expect(stores.workspace.state.active_dashboard_id).toBe('d1');
    expect(stores.workspace.widget('w1')?.type).toBe('chart');
    expect(stores.groups.state.selected_group_id).toBe('g1');
    expect(stores.userSettings.builtinOff('u1')).toEqual(['heatmap']);
  });

  it('saves the settings copy under the identity of the socket token', async () => {
    const { stores, start } = await setup(seedWorkspace, { identity: (tok) => (tok === 'good' ? 'sso:A' : 'sso:other') });
    await start();
    await tick(10);
    flush();
    expect(stores.userSettings.state.identity).toBe('sso:A');
    expect(stores.userSettings.ownerAtStart('sso:A')).toBe('u1');
  });

  it('loads the exchange accounts with the identity they belong to', async () => {
    const { bus, start } = await setup(
      (s) => {
        seedWorkspace(s);
        s.accounts.push({ id: 'acc-1', exchange: 'binance', label: 'Main', read_only: false, access_level: 'trade', shared: false });
      },
      { identity: (tok) => (tok === 'good' ? 'sso:A' : null) },
    );
    expect(bus.accountsOwner()).toBeNull();
    await start();
    await tick(20);
    flush();
    expect(bus.accounts().map((a) => a.id)).toEqual(['acc-1']);
    expect(bus.accountsOwner()).toBe('sso:A');
  });

  it('says which key source did not give its accounts, until it does', async () => {
    const locked = { source: 'keybook', label: 'KeyBook', message: 'KeyBook is locked' };
    const { bus, server, start } = await setup((s) => {
      seedWorkspace(s);
      s.accountsUnavailable.push(locked);
    });
    expect(bus.accountsUnavailable()).toBeNull();
    await start();
    await tick(20);
    flush();
    expect(bus.accountsUnavailable()).toEqual([locked]);
    server.accountsUnavailable = [];
    await bus.reloadAccounts();
    flush();
    expect(bus.accountsUnavailable()).toEqual([]);
  });

  it('puts a changed account in its place in the list, a new one at the end', async () => {
    const { bus, start } = await setup((s) => {
      seedWorkspace(s);
      for (const id of ['acc-1', 'acc-2']) s.accounts.push({ id, exchange: 'binance', label: id, read_only: false, access_level: 'trade', shared: false });
    });
    await start();
    await tick(20);
    flush();
    bus.upsertAccount({ ...bus.accounts()[0]!, label: 'Renamed' });
    bus.upsertAccount({ ...bus.accounts()[0]!, id: 'acc-3', label: 'New' });
    flush();
    expect(bus.accounts().map((a) => a.label)).toEqual(['Renamed', 'acc-2', 'New']);
    bus.dropAccount('acc-2');
    flush();
    expect(bus.accounts().map((a) => a.id)).toEqual(['acc-1', 'acc-3']);
  });

  it('imports the local workspace into an empty server once', async () => {
    const { server, stores, backend, start } = await setup();
    stores.groups.setAll([{ id: 'lg', name: 'Red', color: '#F44336', trading_pair: null, account: null, exchange: null, market: null, description: null, created_ts_us: T, updated_ts_us: T }]);
    stores.workspace.setAll([{ id: 'ld', title: 'Mine', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [
      { id: 'lw', dashboard_id: 'ld', type: 'trades', default_title: 'Trades', user_title: null, position: { x: 1, y: 2, width: 300, height: 200 }, pre_collapse_position: null, config: {}, group_id: 'lg', show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T },
    ] }]);
    await start();
    await tick(30);
    flush();
    expect(server.dashboards.map((d) => d.title)).toEqual(['Mine']);
    expect(server.widgets[0]).toMatchObject({ type: 'trades', group_id: server.groups[0]!.id });
    expect(stores.workspace.state.dashboards[0]?.id).toBe(server.dashboards[0]!.id);
    expect(await backend.getMeta(SYNC_IMPORTED_FLAG)).toBe(true);
  });

  it('applies changes made elsewhere and skips its own echo and stale events', async () => {
    const { server, stores, bus, start } = await setup(seedWorkspace);
    await start();
    await tick(10);
    server.run('mcp', 'widgets.move', { widget_id: 'w1', x: 50, y: 60 });
    await tick(5);
    flush();
    expect(stores.workspace.widget('w1')?.position).toMatchObject({ x: 50, y: 60 });
    // Own change: applied locally at once; the echo does not overwrite a newer local value.
    bus.widgets.update('w1', { user_title: 'BTC' });
    bus.widgets.update('w1', { user_title: 'ETH' });
    await bus.settle();
    await tick(5);
    flush();
    expect(stores.workspace.widget('w1')?.user_title).toBe('ETH');
    expect(server.widgets[0]?.user_title).toBe('ETH');
    // A stale event (rev not above the last one) is dropped.
    const rev = server.rev;
    server.rev = 0;
    server.emit({ domain: 'widget', action: 'deleted', id: 'w1', data: {}, origin: 'mcp' });
    await tick(5);
    flush();
    expect(stores.workspace.widget('w1')).toBeDefined();
    server.rev = rev;
  });

  it('gives optimistic items the server id and sends later commands to it', async () => {
    const { server, stores, bus, start } = await setup(seedWorkspace);
    await start();
    await tick(10);
    const localDash = bus.dashboards.create('Scalping');
    const localWidget = bus.widgets.add(localDash, { type: 'orderbook', position: { x: 0, y: 0, width: 500, height: 650 } });
    bus.widgets.update(localWidget, { user_title: 'Book' });
    flush();
    expect(stores.workspace.state.active_dashboard_id).toBe(localDash);
    await bus.settle();
    await tick(5);
    flush();
    const dash = server.dashboards.find((d) => d.title === 'Scalping')!;
    expect(stores.workspace.state.active_dashboard_id).toBe(dash.id);
    const w = server.widgets.find((x) => x.type === 'orderbook')!;
    expect(w).toMatchObject({ dashboard_id: dash.id, user_title: 'Book' });
    expect(stores.workspace.widget(w.id)?.user_title).toBe('Book');
    expect(stores.workspace.widget(localWidget)).toBeUndefined();
  });

  it('batches frame writes after a pause and raises a widget above the others', async () => {
    const { server, bus, start } = await setup(seedWorkspace);
    server.widgets.push({ ...server.widgets[0]!, id: 'w2', position: { x: 400, y: 0, width: 300, height: 200, z_index: 4 } });
    await start();
    await tick(10);
    server.log = [];
    bus.widgets.setFrames([{ widget_id: 'w1', position: { x: 10, y: 10, width: 300, height: 200, z_index: 1 } }]);
    bus.widgets.setFrames([{ widget_id: 'w1', position: { x: 20, y: 20, width: 300, height: 200, z_index: 1 } }]);
    bus.widgets.bringToFront('w1');
    await bus.settle();
    expect(server.log.filter(([, n]) => n === 'widgets.setFrames')).toHaveLength(1);
    expect(server.widgets[0]?.position).toEqual({ x: 20, y: 20, width: 300, height: 200, z_index: 5 });
  });

  it('keeps a raise that waits for the batch when an older answer arrives (rename right after a click)', async () => {
    const { server, stores, bus, start } = await setup((s) => {
      seedWorkspace(s);
      s.widgets.push({ ...s.widgets[0]!, id: 'w2', position: { x: 400, y: 0, width: 300, height: 200, z_index: 2 } });
    });
    await start();
    await tick(10);
    flush();
    bus.widgets.bringToFront('w1');
    flush();
    expect(stores.workspace.widget('w1')?.position.z_index).toBe(3);
    // The server answers the rename with the frame it has (z 1): the raise is not there yet.
    void bus.widgets.update('w1', { user_title: 'BTC 1h' });
    await tick(2);
    flush();
    expect(stores.workspace.widget('w1')?.user_title).toBe('BTC 1h');
    expect(stores.workspace.widget('w1')?.position.z_index).toBe(3);
    // The batch reaches the server, which then agrees.
    await tick(20);
    flush();
    expect(server.widgets.find((w) => w.id === 'w1')?.position.z_index).toBe(3);
    expect(stores.workspace.widget('w1')?.position.z_index).toBe(3);
  });

  it('lets an update with a frame replace an older frame still on its way', async () => {
    const { server, stores, bus, start } = await setup(seedWorkspace);
    await start();
    await tick(10);
    flush();
    const A = { x: 50, y: 60, width: 300, height: 200, z_index: 1 };
    const B = { x: 800, y: 950, width: 200, height: 40, z_index: 1 };
    server.hold.add('widgets.setFrames');
    bus.widgets.setFrames([{ widget_id: 'w1', position: A }]);
    await tick(20); // the batch is sent; its answer waits
    void bus.widgets.update('w1', { is_minimized: true, position: B });
    await tick(5);
    flush();
    expect(stores.workspace.widget('w1')?.position).toEqual(B);
    server.hold.clear();
    server.release();
    await tick(5);
    // Nothing waits any more: a change made elsewhere shows.
    const C = { x: 10, y: 10, width: 300, height: 200, z_index: 1 };
    const w = server.widgets.find((x) => x.id === 'w1')!;
    w.position = C;
    server.emit({ domain: 'widget', action: 'updated', id: 'w1', data: w, origin: 'other' } as never);
    await tick(5);
    flush();
    expect(stores.workspace.widget('w1')?.position).toEqual(C);
  });

  it('keeps two settings changes made in a row when the first answer comes back', async () => {
    const { server, stores, bus, start } = await setup(seedWorkspace);
    await start();
    await tick(10);
    flush();
    const config = () => JSON.parse(JSON.stringify(stores.workspace.widget('w1')?.config ?? null));
    server.hold.add('widgets.update');
    void bus.widgets.update('w1', { config: { displayDepth: 20 } });
    void bus.widgets.update('w1', { config: { displayDepth: 20, showCumulative: false } });
    await tick(10);
    flush();
    expect(config()).toEqual({ displayDepth: 20, showCumulative: false });
    server.release(); // the answer to the first write: the server has only the depth yet
    await tick(10);
    flush();
    expect(config()).toEqual({ displayDepth: 20, showCumulative: false });
    server.hold.clear();
    server.release();
    await tick(10);
    flush();
    expect(server.widgets.find((w) => w.id === 'w1')?.config).toEqual({ displayDepth: 20, showCumulative: false });
    expect(config()).toEqual({ displayDepth: 20, showCumulative: false });
    // Nothing waits any more: a change made elsewhere shows.
    const w = server.widgets.find((x) => x.id === 'w1')!;
    w.config = { displayDepth: 5 };
    server.emit({ domain: 'widget', action: 'updated', id: 'w1', data: w, origin: 'other' } as never);
    await tick(5);
    flush();
    expect(config()).toEqual({ displayDepth: 5 });
  });

  it('keeps a settings change made while the new widget was being created', async () => {
    const { server, stores, bus, start } = await setup(seedWorkspace);
    await start();
    await tick(10);
    flush();
    server.hold.add('widgets.add');
    server.hold.add('widgets.update');
    const localId = bus.widgets.add('d1', { type: 'trades', position: { x: 10, y: 10, width: 300, height: 200, z_index: 2 } });
    await tick(5);
    void bus.widgets.update(localId, { config: { showStats: true } });
    await tick(5);
    server.release(); // the add answers with the add-time config; the update is on its way after it
    await tick(10);
    flush();
    const trades = () => stores.workspace.active()?.widgets.find((w) => w.type === 'trades');
    expect(trades()?.id.startsWith('local-')).toBe(false);
    expect(JSON.parse(JSON.stringify(trades()?.config))).toEqual({ showStats: true });
    server.hold.clear();
    server.release();
    await tick(10);
    flush();
    expect(server.widgets.find((w) => w.type === 'trades')?.config).toEqual({ showStats: true });
    expect(JSON.parse(JSON.stringify(trades()?.config))).toEqual({ showStats: true });
  });

  it('sends a gesture made during the first import to the new id', async () => {
    const { server, stores, bus, start } = await setup();
    stores.workspace.setAll([{ id: 'local-d', title: 'Main', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [
      { id: 'local-w1', dashboard_id: 'local-d', type: 'chart', default_title: 'Chart', user_title: null, position: { x: 0, y: 0, width: 300, height: 200, z_index: 1 }, pre_collapse_position: null, config: {}, group_id: null, show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T },
      { id: 'local-w2', dashboard_id: 'local-d', type: 'trades', default_title: 'Trades', user_title: null, position: { x: 400, y: 0, width: 300, height: 200, z_index: 2 }, pre_collapse_position: null, config: {}, group_id: null, show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T },
    ] }]);
    flush();
    server.hold.add('widgets.add');
    await start();
    await tick(10);
    // The import waits for its first widget; the user drags the second one meanwhile.
    bus.widgets.setFrames([{ widget_id: 'local-w2', position: { x: 420, y: 300, width: 300, height: 200, z_index: 2 } }]);
    await tick(20);
    server.hold.clear();
    server.release();
    await tick(40);
    flush();
    const trades = server.widgets.find((w) => w.type === 'trades');
    expect(trades?.position).toMatchObject({ x: 420, y: 300 });
    expect(stores.workspace.active()?.widgets.find((w) => w.type === 'trades')?.position).toMatchObject({ x: 420, y: 300 });
  });

  it('goes on with an import cut short: groups on the server, no dashboards', async () => {
    const { server, stores, backend, start } = await setup((s) => {
      s.groups.push({ id: 'g1', name: 'Red', color: '#F44336', trading_pair: null, account: null, exchange: null, market: null, description: null, created_ts_us: T, updated_ts_us: T });
    });
    stores.groups.setAll([{ id: 'local-g', name: 'Red', color: '#F44336', trading_pair: null, account: null, exchange: null, market: null, description: null, created_ts_us: T, updated_ts_us: T }]);
    stores.workspace.setAll([{ id: 'local-d', title: 'Main Dashboard', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [] }]);
    flush();
    await start();
    await tick(30);
    flush();
    expect(server.dashboards.map((d) => d.title)).toEqual(['Main Dashboard']);
    expect(server.groups).toHaveLength(1);
    expect(stores.workspace.state.dashboards.map((d) => d.title)).toEqual(['Main Dashboard']);
    expect(await backend.getMeta(SYNC_IMPORTED_FLAG)).toBe(true);
  });

  it('carries out commands an agent sends to the page and answers them', async () => {
    const { server, stores, start, bus } = await setup((s) => {
      seedWorkspace(s);
      s.dashboards.push({ id: 'd2', title: 'Two', description: null, is_default: false, layout: {}, created_ts_us: T, updated_ts_us: T });
    });
    await start();
    await tick(10);
    expect(await server.uiCommand('get_ui_state', {})).toMatchObject({ ok: true, data: { activeDashboardId: 'd1', widgets: [{ id: 'w1', type: 'chart' }] } });
    expect(await server.uiCommand('set_active_dashboard', { dashboardId: 'd2' })).toMatchObject({ ok: true });
    flush();
    expect(stores.workspace.state.active_dashboard_id).toBe('d2');
    expect(await server.uiCommand('set_widget_settings', { widgetId: 'w1', widgetType: 'chart', settings: { timeframe: '5m' } })).toMatchObject({ ok: true });
    await tick(10);
    flush();
    expect(stores.workspace.widget('w1')?.config).toEqual({ timeframe: '5m' });
    expect(server.widgets[0]?.config).toEqual({ timeframe: '5m' });
    expect(await server.uiCommand('set_active_dashboard', { dashboardId: 'nope' })).toMatchObject({ ok: false });
    expect(await server.uiCommand('explode', {})).toMatchObject({ ok: false, error: "Unknown command 'explode'" });
    // Agent verbs (contract 1.7.0): the focus, collapse and expand, and order proposals.
    expect(await server.uiCommand('set_active_dashboard', { dashboardId: 'd1' })).toMatchObject({ ok: true });
    expect(await server.uiCommand('get_focus', {})).toMatchObject({ ok: true, data: { widget: { id: 'w1', type: 'chart' }, group: { id: 'g1', exchange: 'binance', symbol: 'BTC/USDT' }, chart: { timeframe: '5m', range: null } } });
    // A chart on screen adds the candles in view (ms from the chart, µs in the answer).
    const gone = bus.registerChart(() => 'w1', () => [1_765_324_800_000, 1_766_016_000_000]);
    expect(await server.uiCommand('get_focus', {})).toMatchObject({ data: { chart: { timeframe: '5m', range: { from_ts_us: 1_765_324_800_000_000, to_ts_us: 1_766_016_000_000_000 } } } });
    gone();
    expect(await server.uiCommand('get_focus', {})).toMatchObject({ data: { chart: { range: null } } });
    expect(await server.uiCommand('collapse_widget', { widgetId: 'w1' })).toMatchObject({ ok: true });
    await tick(20);
    flush();
    expect(stores.workspace.widget('w1')?.is_minimized).toBe(true);
    expect(await server.uiCommand('expand_widget', { widgetId: 'w1' })).toMatchObject({ ok: true });
    await tick(20);
    flush();
    expect(stores.workspace.widget('w1')?.is_minimized).toBe(false);
    const proposal = { proposal_id: 'p1', status: 'pending', expires_ts_us: 1, note: null, order: { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 1 } };
    expect(await server.uiCommand('propose_order', proposal)).toMatchObject({ ok: true });
    flush();
    expect(bus.proposals().map((p) => p.proposal_id)).toEqual(['p1']);
    // The card answering it keeps it until it shows its result; another tab's answer closes it.
    bus.holdProposal('p1', true);
    expect(await server.uiCommand('proposal_settled', { proposal_id: 'p1', status: 'failed' })).toMatchObject({ ok: true });
    flush();
    expect(bus.proposals().map((p) => p.status)).toEqual(['failed']);
    bus.dismissProposal('p1');
    expect(await server.uiCommand('propose_order', { ...proposal, proposal_id: 'p2' })).toMatchObject({ ok: true });
    expect(await server.uiCommand('proposal_settled', { proposal_id: 'p2', status: 'placed' })).toMatchObject({ ok: true });
    flush();
    expect(bus.proposals()).toEqual([]);
  });

  it('keeps settings in step and reloads the truth after a refused write', async () => {
    const { server, stores, bus, notes, start } = await setup(seedWorkspace);
    await start();
    await tick(10);
    bus.settings.set('builtinWidgets.disabled', ['heatmap', 'dom']);
    await bus.settle();
    flush();
    expect(server.settings['builtinWidgets.disabled']).toEqual(['heatmap', 'dom']);
    expect(stores.userSettings.builtinOff('u1')).toEqual(['heatmap', 'dom']);
    server.run('other-page', 'settings.delete', { key: 'builtinWidgets.disabled' });
    await tick(5);
    flush();
    expect(stores.userSettings.builtinOff('u1')).toEqual([]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    server.refuse = true;
    bus.widgets.update('w1', { user_title: 'nope' });
    await bus.settle();
    server.refuse = false;
    await tick(20);
    flush();
    expect(notes).toEqual(['Could not save: the widget']);
    expect(stores.workspace.widget('w1')?.user_title).toBeNull();
    warn.mockRestore();
  });

  it('stays local while not signed in', async () => {
    const { server, stores, bus, start } = await setup(seedWorkspace, { token: 'bad' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await start();
    stores.workspace.setAll([{ id: 'x', title: 'X', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [] }]);
    bus.dashboards.update('x', { title: 'Y' });
    await bus.settle();
    flush();
    expect(stores.workspace.dashboard('x')?.title).toBe('Y');
    expect(server.log).toEqual([]);
    warn.mockRestore();
  });
});
