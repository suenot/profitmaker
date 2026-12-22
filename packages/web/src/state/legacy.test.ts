import { describe, expect, it, vi } from 'vitest';
import { memoryBackend, type Backend } from '../persist/backend';
import { initState } from './index';
import { API_TOKEN_KEY, LEGACY_CLEANED_FLAG, LEGACY_FLAG, LEGACY_KEYS, LEGACY_WIDGETS_KEY, SYNC_IMPORTED_FLAG, legacyWidgetBackfill, missingKeys } from './legacy';

const ISO = '2026-12-01T10:00:00.000Z';
const US = Date.parse(ISO) * 1000;

function reactStorage(): Storage {
  const s = new Map<string, string>();
  const storage = {
    get length() {
      return s.size;
    },
    key: (i: number) => [...s.keys()][i] ?? null,
    getItem: (k: string) => s.get(k) ?? null,
    setItem: (k: string, v: string) => void s.set(k, String(v)),
    removeItem: (k: string) => void s.delete(k),
    clear: () => s.clear(),
  } as Storage;
  const put = (k: string, state: unknown, version = 0) => storage.setItem(k, JSON.stringify({ state, version }));
  put(LEGACY_KEYS.dashboards, {
    activeDashboardId: 'd2',
    dashboards: [
      {
        id: 'd1', title: 'Main', isDefault: true, layout: { gridSize: { width: 1920, height: 1080 }, snapToGrid: true, gridStep: 10 },
        createdAt: ISO, updatedAt: ISO,
        widgets: [
          { id: 'w1', type: 'chart', title: 'Chart', defaultTitle: 'Chart', userTitle: 'BTC', position: { x: 10, y: 20, width: 650, height: 330, zIndex: 3 }, config: { timeframe: '1m' }, groupId: 'g1', showGroupSelector: true, isVisible: true, isMinimized: false },
          { id: 'w2', type: 'trades', title: 'Trades', defaultTitle: 'Trades', position: { x: 0, y: 0, width: 200, height: 40, zIndex: 1 }, preCollapsePosition: { x: 5, y: 6, width: 600, height: 550, zIndex: 2 }, config: {}, isVisible: true, isMinimized: true },
          { id: 'w3', type: 'orderForm', title: 'Place Order', defaultTitle: 'Place Order', position: { x: 840, y: 80, width: 350, height: 550, zIndex: 4 }, config: {}, isVisible: true, isMinimized: false },
          { id: 'w4', type: 'userTradingData', title: 'User Trading Data', defaultTitle: 'User Trading Data', position: { x: 0, y: 400, width: 800, height: 650, zIndex: 5 }, config: {}, isVisible: true, isMinimized: false },
          { id: 'w5', type: 'userBalances', title: 'User Balances', defaultTitle: 'User Balances', position: { x: 820, y: 400, width: 700, height: 600, zIndex: 6 }, config: {}, isVisible: true, isMinimized: false },
          { id: 'broken', type: 'orderbook', position: { x: 'left' } },
        ],
      },
      { id: 'd2', title: 'Scalping', createdAt: ISO, updatedAt: ISO, widgets: [], layout: {} },
      { title: 'no id' },
    ],
  });
  put(LEGACY_KEYS.groups, {
    selectedGroupId: 'g1',
    groups: [
      { id: 'g0', name: 'Transparent', color: 'transparent', exchange: 'binance', market: 'spot', tradingPair: 'BTC/USDT', createdAt: ISO, updatedAt: ISO },
      { id: 'g1', name: 'Red', color: '#F44336', account: 'acc-123', createdAt: ISO, updatedAt: ISO },
    ],
  }, 3);
  put(LEGACY_KEYS.deals, { deals: [{ id: 'deal1', name: 'D', trades: [], stocks: 1 }, { name: 'no id' }] });
  put(LEGACY_KEYS.providers, {
    activeProviderId: 'primary-server',
    providers: { 'primary-server': { id: 'primary-server', type: 'ccxt-server', config: { serverUrl: 'https://api.example.com/', token: 'tok-secret-123' } } },
    dataFetchSettings: { method: 'rest', restIntervals: { trades: 2000, candles: 5000, orderbook: 500, balance: 30000, ticker: 600000 } },
  }, 2);
  put(LEGACY_KEYS.hotkeys, { bindings: { buyMarket: 'B', sellMarket: 'S' } }, 1);
  put(LEGACY_KEYS.chartIndicators, {
    widgets: [
      ['w1', { widgetId: 'w1', settings: { sma: true, ema: false, bb: false, rsi: true, macd: false } }],
      ['w2', { widgetId: 'w2', settings: { sma: true } }],
      ['gone', { widgetId: 'gone', settings: { macd: true } }],
      ['bad'],
    ],
  }, 1);
  put(LEGACY_KEYS.orderForm, {
    widgets: [
      ['w3', { widgetId: 'w3', settings: { defaultOrderType: 'stop_loss', defaultTimeInForce: 'IOC', confirmBeforeSubmit: true, postOnly: true, reduceOnly: false } }],
      ['bad', 'x'],
    ],
  }, 1);
  put(LEGACY_KEYS.userBalances, {
    widgets: [['w5', { widgetId: 'w5', settings: { showTotal: false, hideSmallAmounts: true, displayType: 'pie', smallAmountThreshold: 5, selectedAccountId: 'all', groupByAccount: true } }]],
  }, 1);
  put(LEGACY_KEYS.tradingData, {
    widgets: [['w4', { widgetId: 'w4', settings: { activeTab: 'orders', selectedAccountId: 'acc-1', showZeroPositions: true, showClosedOrders: true, tradesLimit: 5000 } }]],
  }, 1);
  put(LEGACY_KEYS.notifications, {
    unreadCount: 1,
    notifications: [{ id: 'n1', type: 'error', title: 'Order failed', message: 'x', timestamp: Date.parse(ISO), read: false, persistent: true }],
  });
  storage.setItem(LEGACY_KEYS.tz, 'utc+3');
  storage.setItem(LEGACY_KEYS.timeUnit, 'ms');
  storage.setItem(LEGACY_KEYS.appearance, JSON.stringify({ mode: 'dark', darkTheme: 'binance' }));
  storage.setItem(LEGACY_KEYS.rightClickInfo, 'true');
  storage.setItem(LEGACY_KEYS.syncImported, '1');
  return storage;
}

describe('moving the React client state', () => {
  it('moves the six stores and the viewer choices once, in contract shape', async () => {
    const backend = memoryBackend();
    const storage = reactStorage();
    const { stores, legacy, host } = await initState({ backend, storage, seed: false });

    expect(legacy?.moved).toEqual(expect.arrayContaining(Object.values(LEGACY_KEYS).filter((k) => k !== LEGACY_KEYS.cookieConsent)));
    expect(legacy?.dropped).toBe(2); // the broken widget and the dashboard without an id

    const ws = stores.workspace.state;
    expect(ws.active_dashboard_id).toBe('d2');
    expect(ws.dashboards.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(ws.dashboards[0]).toMatchObject({ title: 'Main', is_default: true, created_ts_us: US });
    expect(ws.dashboards[0]!.widgets).toEqual([
      expect.objectContaining({ id: 'w1', dashboard_id: 'd1', user_title: 'BTC', group_id: 'g1', position: { x: 10, y: 20, width: 650, height: 330, z_index: 3 }, config: { timeframe: '1m', indicators: ['sma', 'rsi'] } }),
      expect.objectContaining({ id: 'w2', config: {}, is_minimized: true, user_title: null, pre_collapse_position: { x: 5, y: 6, width: 600, height: 550, z_index: 2 } }),
      // A Stop default opens on Market; the time in force is not carried.
      expect.objectContaining({ id: 'w3', type: 'orderForm', config: { defaultType: 'market', confirm: true, postOnly: true, reduceOnly: false, timeInForce: 'IOC' } }),
      // showZeroPositions is dropped (API v2 lists open positions only); the limit is put into range.
      expect.objectContaining({ id: 'w4', type: 'userTradingData', config: { activeTab: 'orders', accountId: 'acc-1', showClosedOrders: true, tradesLimit: 1000 } }),
      expect.objectContaining({ id: 'w5', type: 'userBalances', config: { accountId: 'all', displayType: 'pie', groupByAccount: true, showTotal: false, hideSmall: true, smallUsd: 5 } }),
    ]);

    expect(stores.groups.state.selected_group_id).toBe('g1');
    expect(stores.groups.state.groups.map((g) => [g.id, g.account, g.trading_pair])).toEqual([['g0', null, 'BTC/USDT'], ['g1', 'acc-123', null]]);
    expect(stores.deals.state.deals.map((d) => d.id)).toEqual(['deal1']);
    expect(stores.connection.state).toEqual({
      server_url: 'https://api.example.com',
      fetch: { method: 'rest', provider: null, rest_intervals_ms: { trades: 2000, candles: 5000, orderbook: 500, balance: 30000, ticker: 600000 } },
    });
    expect(stores.hotkeys.state.bindings).toMatchObject({ buyMarket: 'B', sellMarket: 'S', cancelAll: 'Space' });
    expect(stores.notifications.state.items).toEqual([{ id: 'n1', type: 'error', title: 'Order failed', message: 'x', ts_us: US, read: false, persistent: true }]);
    expect(stores.prefs.state).toMatchObject({ tz: 'utc+3', time_unit: 'ms', appearance: { mode: 'dark', darkTheme: 'binance' }, right_click_info_dismissed: true });
    expect(await backend.getMeta(SYNC_IMPORTED_FLAG)).toBe(true);

    // The token goes to its localStorage key, never into IndexedDB.
    expect(storage.getItem(API_TOKEN_KEY)).toBe('tok-secret-123');
    const saved = await backend.getDocs(['workspace', 'groups', 'deals', 'connection', 'hotkeys', 'notifications', 'prefs', 'user-settings']);
    expect(saved.size).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify([...saved.values()])).not.toContain('tok-secret-123');

    // This page has no IndexedDB, so the old keys are the only lasting copy: they stay.
    expect(storage.getItem(LEGACY_KEYS.dashboards)).not.toBeNull();
    expect(await backend.getMeta(LEGACY_FLAG)).toMatchObject({ moved: legacy?.moved });
    host.dispose();
  });

  it('runs once: a second start keeps what the page changed since', async () => {
    const backend = memoryBackend();
    const storage = reactStorage();
    const first = await initState({ backend, storage, seed: false });
    first.stores.workspace.setActive('d1');
    await first.host.flush();
    first.host.dispose();
    const second = await initState({ backend, storage, seed: false });
    expect(second.legacy).toBeNull();
    expect(second.stores.workspace.state.active_dashboard_id).toBe('d1');
    second.host.dispose();
  });

  it('drops accounts of groups saved before version 3 and keeps an existing token', async () => {
    const storage = reactStorage();
    storage.setItem(LEGACY_KEYS.groups, JSON.stringify({ state: { groups: [{ id: 'g1', name: 'Old', color: 'transparent', account: 'someone@example.com' }] }, version: 2 }));
    storage.setItem(API_TOKEN_KEY, 'already-there');
    const { stores, legacy, host } = await initState({ backend: memoryBackend(), storage, seed: false });
    expect(stores.groups.state.groups[0]?.account).toBeNull();
    expect(storage.getItem(API_TOKEN_KEY)).toBe('already-there');
    expect(legacy?.token_moved).toBe(false);
    host.dispose();
  });

  it('prefers the connected server and keeps documents saved before a failed flag write', async () => {
    const storage = reactStorage();
    storage.setItem(LEGACY_KEYS.providers, JSON.stringify({
      state: { providers: {
        'primary-server': { id: 'primary-server', type: 'ccxt-server', status: 'disconnected', config: { serverUrl: 'https://old.example.com' } },
        other: { id: 'other', type: 'ccxt-server', status: 'connected', config: { serverUrl: 'https://live.example.com' } },
      } },
      version: 2,
    }));
    const backend = memoryBackend();
    await backend.putDocs([['workspace', { v: 1, data: { dashboards: [], active_dashboard_id: null }, saved_ts_us: 0, tab: 't' }]]);
    const { stores, host } = await initState({ backend, storage, seed: false });
    expect(stores.connection.state.server_url).toBe('https://live.example.com');
    expect(stores.workspace.state.dashboards).toEqual([]);
    expect(stores.groups.state.groups).toHaveLength(2);
    host.dispose();
  });

  it('starts empty when there is nothing to move', async () => {
    const { stores, legacy, host } = await initState({ backend: memoryBackend(), storage: reactStorageEmpty(), seed: false });
    expect(legacy).toEqual({ moved: [], dropped: 0, token_moved: false });
    expect(stores.workspace.state.dashboards).toEqual([]);
    host.dispose();
  });
});

describe('deleting the old keys (#279)', () => {
  const lasting = (): Backend => ({ ...memoryBackend(), kind: 'indexeddb' });
  const oldKeys = (s: Storage) => Object.values(LEGACY_KEYS).filter((k) => s.getItem(k) !== null);

  it('deletes them after the move, keeping the per-widget settings and the server token', async () => {
    const backend = lasting();
    const storage = reactStorage();
    const { host, stores } = await initState({ backend, storage, seed: false });
    expect(stores.workspace.state.dashboards).toHaveLength(2);
    expect(oldKeys(storage)).toEqual([]);
    expect(storage.getItem(API_TOKEN_KEY)).toBe('tok-secret-123');
    expect(await backend.getMeta(LEGACY_WIDGETS_KEY)).toMatchObject({ w3: [{ type: 'orderForm', patch: { confirm: true } }] });
    expect(await backend.getMeta(LEGACY_CLEANED_FLAG)).toBeTruthy();
    host.dispose();
  });

  it('deletes them in a profile that was moved by an earlier release', async () => {
    const backend = lasting();
    const storage = reactStorage();
    await backend.setMeta(LEGACY_FLAG, { at_ts_us: 1, moved: [], dropped: 0 });
    const { host, legacy } = await initState({ backend, storage, seed: false });
    expect(legacy).toBeNull();
    expect(oldKeys(storage)).toEqual([]);
    expect(await backend.getMeta(LEGACY_WIDGETS_KEY)).toHaveProperty('w1');
    host.dispose();
  });

  it('deletes what nothing reads, also in a profile an earlier release has cleaned (#349)', async () => {
    const backend = lasting();
    const storage = reactStorageEmpty();
    await backend.setMeta(LEGACY_FLAG, { at_ts_us: 1, moved: [], dropped: 0 });
    await backend.setMeta('legacy.cleaned.v1', { at_ts_us: 1 });
    const leftovers = ['dashboard-store.backup', 'appearance', 'theme', 'themeId'];
    for (const key of [...leftovers, 'unrelated']) storage.setItem(key, 'x');
    (await initState({ backend, storage, seed: false })).host.dispose();
    expect(leftovers.filter((k) => storage.getItem(k) !== null)).toEqual([]);
    expect(storage.getItem('unrelated')).toBe('x');
  });

  it('answers the storage only while exchange keys of an old version are in it (#349)', async () => {
    const storage = reactStorageEmpty();
    storage.setItem('user-store', JSON.stringify({ state: { users: [{ accounts: [{ exchange: 'bybit', key: 'k', privateKey: 's' }] }] } }));
    const first = await initState({ backend: lasting(), storage, seed: false });
    expect(first.oldKeys).toBe(storage);
    first.host.dispose();
    storage.setItem('user-store', JSON.stringify({ state: { users: [{ accounts: [] }] } }));
    storage.setItem('encryption-hash', 'h');
    const second = await initState({ backend: lasting(), storage, seed: false });
    expect(second.oldKeys).toBeNull();
    expect(storage.getItem('user-store') ?? storage.getItem('encryption-hash')).toBeNull();
    second.host.dispose();
  });

  it('keeps them when the move could not be saved', async () => {
    const backend: Backend = { ...lasting(), putDocs: () => Promise.reject(new Error('disk full')) };
    const storage = reactStorage();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { host } = await initState({ backend, storage, seed: false });
    expect(oldKeys(storage)).toContain(LEGACY_KEYS.dashboards);
    expect(await backend.getMeta(LEGACY_CLEANED_FLAG)).toBeUndefined();
    warn.mockRestore();
    host.dispose();
  });

  it('never reads or writes them again after the first start', async () => {
    const backend = lasting();
    (await initState({ backend, storage: reactStorageEmpty(), seed: false })).host.dispose();
    const touched: string[] = [];
    const watched = new Proxy(reactStorageEmpty(), {
      get(target, prop) {
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? (...args: unknown[]) => (touched.push(`${String(prop)} ${String(args[0])}`), (v as (...a: unknown[]) => unknown).apply(target, args)) : v;
      },
    });
    (await initState({ backend, storage: watched, seed: false })).host.dispose();
    // Only the look for exchange keys of an old version is repeated (oldKeys.ts).
    expect(touched.filter((t) => !/ (user-store|encryption-(salt|hash))$/.test(t))).toEqual([]);
  });
});

function reactStorageEmpty(): Storage {
  const s = reactStorage();
  s.clear();
  return s;
}

describe('legacy backfill (#274)', () => {
  it('reads the React per-widget stores again, by widget id and type', () => {
    const patches = legacyWidgetBackfill(reactStorage());
    expect(patches.get('w1')).toEqual([{ type: 'chart', patch: { indicators: expect.arrayContaining(['sma', 'rsi']) } }]);
    expect(patches.get('w3')?.[0]).toMatchObject({ type: 'orderForm', patch: { confirm: true, timeInForce: 'IOC' } });
    expect(patches.has('bad')).toBe(false);
  });

  it('keeps only the keys the server config lacks', () => {
    expect(missingKeys({ timeframe: '1h', indicators: [] }, { indicators: ['ema'], style: 'line' })).toEqual({ style: 'line' });
    expect(missingKeys(null, { a: 1 })).toEqual({ a: 1 });
  });
});
