import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { asUs } from '../lib/time';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import type { Sessions } from '../session/sessions';
import type { Sso } from '../session/sso';
import { createStores } from '../state/stores';
import type { Bus } from '../sync/bus';
import { createAppearance } from './appearanceState';
import { TabNavigation } from './TabNavigation';

const T = asUs(1);

async function settleAsync() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    flush();
  }
}

function setup(url = '/', opts: { initialSynced?: boolean; exchanges?: string[]; symbols?: Record<string, string[]> } = {}) {
  window.history.replaceState(null, '', url);
  const host = createDocHost({ backend: memoryBackend() });
  const stores = createStores(host);
  const [synced, setSynced] = createSignal(opts.initialSynced ?? false);
  let seq = 0;
  const createdDashboards: string[] = [];
  const createdGroups: Array<Record<string, unknown>> = [];
  const addedWidgets: Array<{ dashboardId: string; input: Record<string, unknown> }> = [];
  const bus = {
    synced,
    query: vi.fn(async (name: string, input: { exchange?: string; market?: string }) => {
      if (name === 'market.exchanges') return { exchanges: opts.exchanges ?? ['binance', 'kucoin'] };
      if (name === 'market.symbols') {
        const ex = input.exchange ?? '';
        return { exchange: ex, market: input.market, symbols: opts.symbols?.[ex] ?? ['ETH/BTC', 'BTC/USDT'] };
      }
      throw new Error(`unexpected ${name}`);
    }),
    dashboards: {
      setActive: (id: string) => stores.workspace.setActive(id),
      create: (title: string, extra?: { description?: string }) => {
        const id = `server-${++seq}`;
        createdDashboards.push(id);
        stores.workspace.upsertDashboard({
          id,
          title,
          description: extra?.description ?? null,
          is_default: false,
          layout: {},
          created_ts_us: T,
          updated_ts_us: T,
        });
        stores.workspace.setActive(id);
        return id;
      },
      update: vi.fn(),
      remove: vi.fn(),
    },
    groups: {
      create: (input: Record<string, unknown>) => {
        const id = `grp-${++seq}`;
        createdGroups.push(input);
        stores.groups.upsert({
          id,
          name: String(input.name ?? id),
          color: String(input.color ?? '#00BCD4'),
          trading_pair: typeof input.trading_pair === 'string' ? input.trading_pair : null,
          account: null,
          exchange: typeof input.exchange === 'string' ? input.exchange : null,
          market: typeof input.market === 'string' ? input.market : null,
          description: null,
          created_ts_us: T,
          updated_ts_us: T,
        });
        return id;
      },
    },
    widgets: {
      add: (dashboardId: string, input: Record<string, unknown>) => {
        const id = `wid-${++seq}`;
        addedWidgets.push({ dashboardId, input });
        stores.workspace.upsertWidget({
          id,
          dashboard_id: dashboardId,
          type: String(input.type),
          default_title: String(input.default_title ?? input.type),
          user_title: null,
          position: input.position as never,
          pre_collapse_position: null,
          config: {},
          group_id: typeof input.group_id === 'string' ? input.group_id : null,
          show_group_selector: true,
          is_visible: true,
          is_minimized: false,
          created_ts_us: T,
          updated_ts_us: T,
        });
        return id;
      },
    },
  } as unknown as Bus;

  const sso = { status: () => 'unauthenticated', login: vi.fn(), addLogin: vi.fn(), switchTo: vi.fn(), logout: vi.fn(), logoutAll: vi.fn() } as unknown as Sso;
  const sessions = { state: () => ({ sessions: [] }), active: () => null, user: () => null, stale: () => false } as unknown as Sessions;

  const mount = (onParentContextMenu?: (e: MouseEvent) => void) =>
    render(() => {
      const appearance = createAppearance(stores.prefs);
      return (
        <div onContextMenu={onParentContextMenu}>
          <TabNavigation
            workspace={stores.workspace}
            groups={stores.groups}
            bus={bus}
            notifications={stores.notifications}
            appearance={appearance}
            sso={sso}
            sessions={sessions}
            onOpenNotifications={() => undefined}
            onOpenAppearance={() => undefined}
          />
        </div>
      );
    });

  return { host, stores, setSynced, createdDashboards, createdGroups, addedWidgets, mount };
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TabNavigation links', () => {
  it('waits for sync (preserving the link across sign-in), creates one dashboard with two groups, replaces the URL, and reload creates no second one', async () => {
    const ctx = setup('/?pair=ETH/BTC&exchanges=binance,kucoin', { initialSynced: false });
    ctx.stores.workspace.setAll([
      { id: 'd-main', title: 'Main Dashboard', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [] },
    ]);
    ctx.mount();
    await settleAsync();

    // Before sign-in/sync completes, the query stays intact and nothing is created.
    expect(window.location.search).toBe('?pair=ETH/BTC&exchanges=binance,kucoin');
    expect(ctx.createdDashboards).toHaveLength(0);

    ctx.setSynced(true);
    await settleAsync();

    expect(ctx.createdDashboards).toHaveLength(1);
    const createdId = ctx.createdDashboards[0]!;
    expect(ctx.stores.workspace.dashboard(createdId)?.title).toBe('ETH/BTC');
    expect(ctx.createdGroups).toHaveLength(2);
    expect(ctx.addedWidgets).toHaveLength(4);
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe(`#dashboard/${createdId}`);
    // Existing dashboard is untouched.
    expect(ctx.stores.workspace.dashboard('d-main')?.title).toBe('Main Dashboard');

    // Simulate reload at the replaced URL: no second dashboard is created.
    cleanup();
    ctx.mount();
    await settleAsync();
    expect(ctx.createdDashboards).toHaveLength(1);
    expect(ctx.stores.workspace.state.active_dashboard_id).toBe(createdId);
    ctx.host.dispose();
  });

  it('keeps #dashboard/<id> links working across initial sync', async () => {
    const ctx = setup('/#dashboard/d-two', { initialSynced: false });
    ctx.stores.workspace.setAll([
      { id: 'd-one', title: 'One', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [] },
    ]);
    ctx.mount();
    await settleAsync();
    expect(ctx.stores.workspace.state.active_dashboard_id).toBe('d-one');
    expect(window.location.hash).toBe('#dashboard/d-two');

    ctx.stores.workspace.upsertDashboard({
      id: 'd-two',
      title: 'Two',
      description: null,
      is_default: false,
      layout: {},
      created_ts_us: T,
      updated_ts_us: T,
    });
    ctx.setSynced(true);
    await settleAsync();
    expect(ctx.stores.workspace.state.active_dashboard_id).toBe('d-two');
    expect(window.location.hash).toBe('#dashboard/d-two');
    ctx.host.dispose();
  });

  it('refuses invalid links with a notification, strips the query, and creates nothing', async () => {
    const ctx = setup('/?pair=%3Cscript%3Ealert(1)%3C/script%3E&exchanges=binance', { initialSynced: true });
    ctx.mount();
    await settleAsync();
    expect(ctx.createdDashboards).toHaveLength(0);
    expect(window.location.search).toBe('');
    expect(ctx.stores.notifications.state.items[0]).toMatchObject({ type: 'error', title: 'Invalid link' });
    ctx.host.dispose();
  });

  it('copies a shareable link from the dashboard tab context menu without bubbling to the workspace menu', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const ctx = setup('/?pair=ETH/BTC&exchanges=binance,kucoin', { initialSynced: true });
    const parentContextMenu = vi.fn();
    ctx.mount(parentContextMenu);
    await settleAsync();
    const createdId = ctx.createdDashboards[0]!;
    const tab = document.querySelector(`[data-dashboard-tab="${createdId}"]`)!;
    fireEvent.contextMenu(tab);
    flush();
    expect(parentContextMenu).not.toHaveBeenCalled();

    const copyBtn = document.querySelector('[data-pm-copy-link]') as HTMLButtonElement;
    expect(copyBtn).not.toBeNull();
    expect(copyBtn.disabled).toBe(false);
    fireEvent.click(copyBtn);
    await settleAsync();

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/?pair=ETH/BTC&exchanges=binance,kucoin`);
    expect(ctx.stores.notifications.state.items[0]).toMatchObject({ type: 'success', title: 'Link copied' });
    ctx.host.dispose();
  });
});
