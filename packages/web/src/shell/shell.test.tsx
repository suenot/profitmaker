import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { asUs } from '../lib/time';
import { initState } from '../state';
import { createStores } from '../state/stores';
import type { Bus } from '../sync/bus';
import { offeredWidgets } from '../widgets/catalog';
import { createPrefs } from '../state/prefs';
import { TimezoneToggle } from './status';
import { WidgetMenu } from './WidgetMenu';

afterEach(cleanup);
const T = asUs(1);

function fakeBus(log: unknown[]): Bus {
  return {
    widgets: {
      add: (dashboardId: string, input: unknown) => {
        log.push(['add', dashboardId, input]);
        return 'local-1';
      },
      bringToFront: (id: string) => log.push(['front', id]),
    },
  } as unknown as Bus;
}

describe('add-widget menu', () => {
  it('hides a widget switched off in the saved settings on the first render (parity fix 1)', async () => {
    const backend = memoryBackend();
    const first = await initState({ backend, storage: null });
    first.stores.userSettings.setAll('u1', { 'builtinWidgets.disabled': ['heatmap', 'system.moduleStore'] }, 'sso:s1');
    await first.host.flush();
    first.host.dispose();

    // A new start: the server has not answered; the identity is the same.
    const { stores, host } = await initState({ backend, storage: null });
    const owner = stores.userSettings.ownerAtStart('sso:s1');
    render(() => <WidgetMenu x={10} y={10} onClose={() => undefined} workspace={stores.workspace} groups={stores.groups} bus={fakeBus([])} off={() => stores.userSettings.builtinOff(owner)} dev={false} />);
    expect(document.querySelector('[data-pm-menu-item="heatmap"]')).toBeNull();
    expect(document.querySelector('[data-pm-menu-item="chart"]')).not.toBeNull();
    // The Module Store is locked on: it stays whatever the list says.
    expect(document.querySelector('[data-pm-menu-item="system.moduleStore"]')).not.toBeNull();
    host.dispose();
  });

  it('adds a widget centred, above the others, bound to the transparent group when it trades', () => {
    const host = createDocHost({ backend: memoryBackend() });
    const stores = createStores(host);
    stores.workspace.setAll([{ id: 'd1', title: 'Main', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [
      { id: 'w1', dashboard_id: 'd1', type: 'chart', default_title: 'Chart', user_title: null, position: { x: 0, y: 0, width: 100, height: 100, z_index: 7 }, pre_collapse_position: null, config: {}, group_id: null, show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T },
    ] }]);
    stores.groups.setAll([{ id: 'gT', name: 'Transparent', color: 'transparent', trading_pair: 'BTC/USDT', account: null, exchange: 'binance', market: 'spot', description: null, created_ts_us: T, updated_ts_us: T }]);
    flush();
    const log: unknown[] = [];
    let closed = false;
    render(() => <WidgetMenu x={10} y={10} onClose={() => (closed = true)} workspace={stores.workspace} groups={stores.groups} bus={fakeBus(log)} off={() => []} dev={false} />);
    fireEvent.click(document.querySelector('[data-pm-menu-item="orderbook"]')!);
    expect(closed).toBe(true);
    const [, dashboardId, input] = log[0] as [string, string, { position: { width: number; z_index: number }; group_id?: string; default_title: string }];
    expect(dashboardId).toBe('d1');
    expect(input.position).toMatchObject({ width: 500, z_index: 8 });
    expect(input.group_id).toBe('gT');
    expect(input.default_title).toBe('Order Book');
    host.dispose();
  });

  it('shows a hidden or collapsed Module Store again instead of adding a second one', () => {
    const host = createDocHost({ backend: memoryBackend() });
    const stores = createStores(host);
    const pre = { x: 40, y: 60, width: 700, height: 550, z_index: 3 };
    stores.workspace.setAll([{ id: 'd1', title: 'Main', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [
      { id: 'ms', dashboard_id: 'd1', type: 'system.moduleStore', default_title: 'Module Store', user_title: null, position: { x: 10, y: 850, width: 200, height: 40, z_index: 3 }, pre_collapse_position: pre, config: {}, group_id: null, show_group_selector: false, is_visible: true, is_minimized: true, created_ts_us: T, updated_ts_us: T },
    ] }]);
    flush();
    const log: unknown[] = [];
    const bus = { widgets: { add: () => log.push('add'), update: (id: string, patch: unknown) => log.push(['update', id, patch]), bringToFront: (id: string) => log.push(['front', id]) } } as unknown as Bus;
    render(() => <WidgetMenu x={10} y={10} onClose={() => undefined} workspace={stores.workspace} groups={stores.groups} bus={bus} off={() => []} dev={false} />);
    fireEvent.click(document.querySelector('[data-pm-menu-item="system.moduleStore"]')!);
    expect(log).toEqual([['update', 'ms', { is_visible: true, is_minimized: false, position: { ...pre, z_index: 4 }, pre_collapse_position: null }]]);
    host.dispose();
  });

  it('lists dev-only diagnostics in dev builds only', () => {
    expect(offeredWidgets({ off: [], dev: false }).some((w) => w.type === 'pairs')).toBe(false);
    expect(offeredWidgets({ off: [], dev: true }).some((w) => w.type === 'pairs')).toBe(true);
    expect(screen).toBeDefined();
  });

  it('offers signals only on a server that has them', () => {
    const offered = (features?: object) => offeredWidgets({ off: [], dev: false, features: features as never }).some((w) => w.type === 'signals');
    expect([offered(), offered({ signals: false }), offered({ signals: true })]).toEqual([false, false, true]);
  });
});

describe('the time menu of the status bar', () => {
  it('switches every shown time between µs and ms and keeps the choice', () => {
    const prefs = createPrefs(createDocHost({ backend: memoryBackend() }));
    render(() => (
      <TimezoneToggle value={prefs.state.tz} onChange={(tz) => prefs.set('tz', tz)} unit={prefs.state.time_unit} onUnit={(unit) => prefs.set('time_unit', unit)} />
    ));
    fireEvent.contextMenu(screen.getByTestId('tz-toggle'));
    flush();
    const pressed = () => ['µs', 'ms'].map((name) => screen.getByRole('button', { name }).getAttribute('aria-pressed'));
    expect(pressed()).toEqual(['true', 'false']);
    fireEvent.click(screen.getByRole('button', { name: 'ms' }));
    flush();
    expect(prefs.state.time_unit).toBe('ms');
    // The menu stays open: the time zone is a separate choice.
    expect(pressed()).toEqual(['false', 'true']);
  });
});
