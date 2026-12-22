import { dealsFromV1 } from './deals';
import type { DashboardWithWidgets, Group } from '@profitmaker/types/contract';
import { usFromLegacyTime } from '../lib/time';
import { legacyOrderFormConfig } from '../widgets/orderform/config';
import { legacyTradingDataConfig } from '../widgets/tradingdata/config';
import { legacyUserBalancesConfig } from '../widgets/userbalances/config';
import { isTzValue } from '../lib/tz';
import type { Backend } from '../persist/backend';
import type { DocHost } from '../persist/host';
import type { Stores } from './stores';
import { DEFAULT_FETCH, normalizeServerUrl, sanitizeFetch } from './connection';
import { pickSelected } from './groups';
import { mergeBindings } from './hotkeys';
import { sanitizeNotification, MAX_NOTIFICATIONS } from './notifications';
import { initialPrefs, type PrefsDoc } from './prefs';
import { isRow, sanitizeDashboard, sanitizeGroup } from './sanitize';
import { pickActive } from './workspace';

/**
 * One-time move of the localStorage state of the first client (React, removed
 * in 4.0.0) into IndexedDB, for a browser that last opened the terminal
 * before 3.20.0. It runs once per browser profile (a flag in the backend's
 * meta store); then `deleteLegacyKeys` deletes the old keys. Credentials
 * never go to IndexedDB: a server token saved with the old data provider
 * moves to the `profitmaker.apiToken` key.
 */

export const LEGACY_FLAG = 'legacy.localStorage.v1';
/** Meta flag: the old localStorage keys are deleted. */
/** v2: the leftovers go too, also where v1 was set. */
export const LEGACY_CLEANED_FLAG = 'legacy.cleaned.v2';
/** Meta key of the per-widget settings kept for the backfill: widget id to patches. */
export const LEGACY_WIDGETS_KEY = 'legacy.widgetSettings.v1';
export const SYNC_IMPORTED_FLAG = 'sync.imported';
export const API_TOKEN_KEY = 'profitmaker.apiToken';

export const LEGACY_KEYS = {
  dashboards: 'dashboard-store',
  groups: 'group-store',
  deals: 'deals-store',
  providers: 'data-provider-store',
  hotkeys: 'profitmaker-hotkeys',
  notifications: 'notification-store',
  chartIndicators: 'chart-indicators-store',
  orderForm: 'order-form-widget-store',
  tradingData: 'user-trading-data-widget-store',
  userBalances: 'user-balances-widget-store',
  tz: 'tz',
  timeUnit: 'profitmaker.timeUnit',
  appearance: 'appearance.v2',
  rightClickInfo: 'rightClickInfoDismissed',
  cookieConsent: 'cookie-consent',
  syncImported: 'profitmaker.sync.imported',
} as const;

/** Entries of the first client that nothing reads: a copy of the dashboards from before a repair, and the theme before `appearance.v2`. */
const LEGACY_LEFTOVERS = ['dashboard-store.backup', 'appearance', 'theme', 'themeId'] as const;

export interface LegacyReport {
  /** localStorage keys whose data was moved. */
  moved: string[];
  /** Saved dashboards or widgets that could not be read and were left behind. */
  dropped: number;
  /** A server token moved to profitmaker.apiToken. */
  token_moved: boolean;
}

type Row = Record<string, unknown>;

/** A zustand persist entry: { state, version }. */
function readPersisted(storage: Storage, key: string): { state: Row; version: number } | undefined {
  const raw = storage.getItem(key);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRow(parsed) || !isRow(parsed.state)) return undefined;
    return { state: parsed.state, version: typeof parsed.version === 'number' ? parsed.version : 0 };
  } catch {
    return undefined;
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const us = (v: unknown): number => usFromLegacyTime(v) ?? 0;

/**
 * The indicators each React chart draws (`chart-indicators-store`, a zustand
 * map of widget id to { settings: { sma: true, ... } }): widget id to the ids
 * switched on. The SolidJS chart keeps them in its widget config.
 */
export function legacyChartIndicators(state: Row | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const list = state?.widgets;
  if (!Array.isArray(list)) return out;
  for (const pair of list) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [id, entry] = pair as [unknown, unknown];
    if (typeof id !== 'string' || !isRow(entry) || !isRow(entry.settings)) continue;
    const on = Object.entries(entry.settings).filter(([, v]) => v === true).map(([k]) => k);
    if (on.length > 0) out.set(id, on);
  }
  return out;
}

/**
 * The settings each React Place Order kept (`order-form-widget-store`, a
 * zustand map of widget id to { settings }): widget id to a config patch.
 */
export function legacyOrderForms(state: Row | undefined): Map<string, Row> {
  return legacyWidgetPatches(state, legacyOrderFormConfig);
}

/**
 * A React per-widget settings store (a zustand map of widget id to
 * { settings }, `widgetSettingsPersistOptions`): widget id to a config patch.
 */
export function legacyWidgetPatches(state: Row | undefined, toPatch: (settings: unknown) => object): Map<string, Row> {
  const out = new Map<string, Row>();
  const list = state?.widgets;
  if (!Array.isArray(list)) return out;
  for (const pair of list) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [id, entry] = pair as [unknown, unknown];
    if (typeof id !== 'string' || !isRow(entry)) continue;
    const patch = toPatch(entry.settings) as Row;
    if (Object.keys(patch).length > 0) out.set(id, patch);
  }
  return out;
}

/** Meta flag of the backfill, per user: `legacy.backfill.v1:<user id>`. */
export const LEGACY_BACKFILL_FLAG = 'legacy.backfill.v1';

/** A config patch the React client kept for one widget in a store of its own. */
export interface LegacyPatch {
  type: string;
  patch: Row;
}

/**
 * The settings the React client kept per widget (chart indicators, order
 * forms, trading data, balances), read from its stores: widget id to patches.
 * For a signed-in profile whose dashboards live on the server, the local move
 * never reaches the server widgets; the bus backfills them once per user from
 * the copy `deleteLegacyKeys` keeps (#274).
 */
export function legacyWidgetBackfill(storage: Storage): Map<string, LegacyPatch[]> {
  const out = new Map<string, LegacyPatch[]>();
  const add = (type: string, patches: ReadonlyMap<string, Row>) => {
    for (const [id, patch] of patches) out.set(id, [...(out.get(id) ?? []), { type, patch }]);
  };
  const indicators = legacyChartIndicators(readPersisted(storage, LEGACY_KEYS.chartIndicators)?.state);
  add('chart', new Map([...indicators].map(([id, list]) => [id, { indicators: list } as Row])));
  add('orderForm', legacyOrderForms(readPersisted(storage, LEGACY_KEYS.orderForm)?.state));
  add('userTradingData', legacyWidgetPatches(readPersisted(storage, LEGACY_KEYS.tradingData)?.state, legacyTradingDataConfig));
  add('userBalances', legacyWidgetPatches(readPersisted(storage, LEGACY_KEYS.userBalances)?.state, legacyUserBalancesConfig));
  return out;
}

/** The keys of a legacy patch a widget config does not have yet: the server's values are never overwritten. */
export function missingKeys(config: unknown, patch: Row): Row {
  const have = isRow(config) ? config : {};
  const out: Row = {};
  for (const [k, v] of Object.entries(patch)) if (!(k in have)) out[k] = v;
  return out;
}

/** Settings the React client kept beside the dashboards, per widget id. */
export interface LegacyWidgetSettings {
  chartIndicators?: ReadonlyMap<string, string[]>;
  orderForms?: ReadonlyMap<string, Row>;
  tradingData?: ReadonlyMap<string, Row>;
  userBalances?: ReadonlyMap<string, Row>;
}

/** A widget's config with the settings the React client kept for it elsewhere. */
function legacyConfig(w: Row, extra: LegacyWidgetSettings): unknown {
  const id = typeof w.id === 'string' ? w.id : '';
  const base = isRow(w.config) ? w.config : {};
  if (w.type === 'chart' && extra.chartIndicators?.has(id)) return { ...base, indicators: extra.chartIndicators.get(id) };
  if (w.type === 'orderForm' && extra.orderForms?.has(id)) return { ...base, ...extra.orderForms.get(id) };
  if (w.type === 'userTradingData' && extra.tradingData?.has(id)) return { ...base, ...extra.tradingData.get(id) };
  if (w.type === 'userBalances' && extra.userBalances?.has(id)) return { ...base, ...extra.userBalances.get(id) };
  return w.config;
}

/** A React dashboard (camelCase, ISO times) in contract shape, with the settings the React client kept per widget. */
export function legacyDashboard(v: unknown, extra: LegacyWidgetSettings = {}): { dashboard?: DashboardWithWidgets; dropped: number } {
  if (!isRow(v)) return { dropped: 1 };
  const widgets = Array.isArray(v.widgets) ? v.widgets : [];
  const mapped = widgets.map((w) =>
    isRow(w)
      ? {
          id: w.id,
          type: w.type,
          default_title: w.defaultTitle ?? w.title,
          user_title: str(w.userTitle),
          position: w.position,
          pre_collapse_position: w.preCollapsePosition,
          config: legacyConfig(w, extra),
          group_id: str(w.groupId),
          show_group_selector: w.showGroupSelector,
          is_visible: w.isVisible,
          is_minimized: w.isMinimized,
          created_ts_us: us(v.createdAt),
          updated_ts_us: us(v.updatedAt),
        }
      : w,
  );
  const dashboard = sanitizeDashboard({
    id: v.id,
    title: v.title,
    description: str(v.description),
    is_default: v.isDefault === true,
    layout: v.layout,
    created_ts_us: us(v.createdAt),
    updated_ts_us: us(v.updatedAt),
    widgets: mapped,
  });
  if (!dashboard) return { dropped: 1 + widgets.length };
  return { dashboard, dropped: widgets.length - dashboard.widgets.length };
}

/** A React group in contract shape. Before version 3 an old build seeded a placeholder account, so those accounts are dropped. */
export function legacyGroup(v: unknown, version: number): Group | undefined {
  if (!isRow(v)) return undefined;
  return sanitizeGroup({
    id: v.id,
    name: v.name,
    color: v.color,
    trading_pair: str(v.tradingPair),
    account: version >= 3 ? str(v.account) : null,
    exchange: str(v.exchange),
    market: str(v.market),
    description: str(v.description),
    created_ts_us: us(v.createdAt),
    updated_ts_us: us(v.updatedAt),
  });
}

/**
 * Deletes the old localStorage keys once their data is in IndexedDB, after
 * keeping the per-widget settings the backfill still needs. Without IndexedDB
 * (a private window) the keys are the only copy, so they stay.
 */
export async function deleteLegacyKeys(backend: Backend, storage: Storage): Promise<void> {
  if (await backend.getMeta(LEGACY_CLEANED_FLAG)) return;
  // A copy already there is from a start that stopped halfway: the keys left now may be fewer.
  if (!(await backend.getMeta(LEGACY_WIDGETS_KEY))) {
    const patches = legacyWidgetBackfill(storage);
    if (patches.size > 0) await backend.setMeta(LEGACY_WIDGETS_KEY, Object.fromEntries(patches));
  }
  if (backend.kind !== 'indexeddb') return;
  for (const key of [...Object.values(LEGACY_KEYS), ...LEGACY_LEFTOVERS]) storage.removeItem(key);
  await backend.setMeta(LEGACY_CLEANED_FLAG, { at_ts_us: Date.now() * 1000 });
}

export async function migrateLegacyStorage(host: DocHost, stores: Stores, storage: Storage): Promise<LegacyReport | null> {
  if (await host.backend.getMeta(LEGACY_FLAG)) return null;
  const report: LegacyReport = { moved: [], dropped: 0, token_moved: false };
  // A document already saved by this client (an earlier start whose flag
  // write failed) is newer than the React data: leave it as it is.
  const saved = await host.backend.getDocs(['workspace', 'groups', 'deals', 'connection', 'hotkeys', 'notifications', 'prefs']);
  const fresh = (name: string) => !saved.has(name);

  const dash = fresh('workspace') ? readPersisted(storage, LEGACY_KEYS.dashboards) : undefined;
  if (dash) {
    const list = Array.isArray(dash.state.dashboards) ? dash.state.dashboards : [];
    const indicators = legacyChartIndicators(readPersisted(storage, LEGACY_KEYS.chartIndicators)?.state);
    const orderForms = legacyOrderForms(readPersisted(storage, LEGACY_KEYS.orderForm)?.state);
    const tradingData = legacyWidgetPatches(readPersisted(storage, LEGACY_KEYS.tradingData)?.state, legacyTradingDataConfig);
    const userBalances = legacyWidgetPatches(readPersisted(storage, LEGACY_KEYS.userBalances)?.state, legacyUserBalancesConfig);
    const dashboards: DashboardWithWidgets[] = [];
    for (const d of list) {
      const r = legacyDashboard(d, { chartIndicators: indicators, orderForms, tradingData, userBalances });
      report.dropped += r.dropped;
      if (r.dashboard) dashboards.push(r.dashboard);
    }
    stores.workspace.doc.replace({ dashboards, active_dashboard_id: pickActive(dashboards, str(dash.state.activeDashboardId)) });
    report.moved.push(LEGACY_KEYS.dashboards);
    if (indicators.size > 0) report.moved.push(LEGACY_KEYS.chartIndicators);
    if (orderForms.size > 0) report.moved.push(LEGACY_KEYS.orderForm);
    if (tradingData.size > 0) report.moved.push(LEGACY_KEYS.tradingData);
    if (userBalances.size > 0) report.moved.push(LEGACY_KEYS.userBalances);
  }

  const groups = fresh('groups') ? readPersisted(storage, LEGACY_KEYS.groups) : undefined;
  if (groups) {
    const list = Array.isArray(groups.state.groups) ? groups.state.groups.flatMap((g) => legacyGroup(g, groups.version) ?? []) : [];
    stores.groups.doc.replace({ groups: list, selected_group_id: pickSelected(list, str(groups.state.selectedGroupId)) });
    report.moved.push(LEGACY_KEYS.groups);
  }

  const deals = fresh('deals') ? readPersisted(storage, LEGACY_KEYS.deals) : undefined;
  if (deals && Array.isArray(deals.state.deals)) {
    stores.deals.doc.replace({
      deals: dealsFromV1(deals.state.deals),
    });
    report.moved.push(LEGACY_KEYS.deals);
  }

  const providers = fresh('connection') ? readPersisted(storage, LEGACY_KEYS.providers) : undefined;
  if (providers) {
    const all = isRow(providers.state.providers) ? Object.values(providers.state.providers) : [];
    const servers = all.filter((p): p is Row => isRow(p) && p.type === 'ccxt-server' && isRow(p.config));
    // The React client used the connected server first, then primary-server.
    const primary = servers.find((p) => p.status === 'connected') ?? servers.find((p) => p.id === 'primary-server') ?? servers[0];
    const config = (primary?.config ?? {}) as Row;
    const legacyFetch = isRow(providers.state.dataFetchSettings) ? providers.state.dataFetchSettings : {};
    stores.connection.doc.replace({
      server_url: normalizeServerUrl(config.serverUrl),
      fetch: sanitizeFetch({ method: legacyFetch.method, rest_intervals_ms: legacyFetch.restIntervals ?? DEFAULT_FETCH.rest_intervals_ms }),
    });
    const token = str(config.token);
    if (token && !storage.getItem(API_TOKEN_KEY)) {
      storage.setItem(API_TOKEN_KEY, token);
      report.token_moved = true;
    }
    report.moved.push(LEGACY_KEYS.providers);
  }

  const hotkeys = fresh('hotkeys') ? readPersisted(storage, LEGACY_KEYS.hotkeys) : undefined;
  if (hotkeys) {
    stores.hotkeys.doc.replace({ bindings: mergeBindings(hotkeys.state.bindings) });
    report.moved.push(LEGACY_KEYS.hotkeys);
  }

  const notifications = fresh('notifications') ? readPersisted(storage, LEGACY_KEYS.notifications) : undefined;
  if (notifications && Array.isArray(notifications.state.notifications)) {
    const items = notifications.state.notifications
      .flatMap((n) => (isRow(n) ? (sanitizeNotification({ ...n, ts_us: us(n.timestamp) }) ?? []) : []))
      .slice(0, MAX_NOTIFICATIONS);
    stores.notifications.doc.replace({ items });
    report.moved.push(LEGACY_KEYS.notifications);
  }

  // Plain keys of the viewer's choices.
  const prefs: PrefsDoc = { ...initialPrefs() };
  let prefsMoved = false;
  const tz = storage.getItem(LEGACY_KEYS.tz);
  if (isTzValue(tz)) {
    prefs.tz = tz;
    prefsMoved = true;
    report.moved.push(LEGACY_KEYS.tz);
  }
  const unit = storage.getItem(LEGACY_KEYS.timeUnit);
  if (unit === 'ms' || unit === 'us') {
    prefs.time_unit = unit;
    prefsMoved = true;
    report.moved.push(LEGACY_KEYS.timeUnit);
  }
  const appearance = storage.getItem(LEGACY_KEYS.appearance);
  if (appearance) {
    try {
      const parsed = JSON.parse(appearance) as unknown;
      if (isRow(parsed)) {
        prefs.appearance = parsed;
        prefsMoved = true;
        report.moved.push(LEGACY_KEYS.appearance);
      }
    } catch {
      // unreadable: the shell starts from its defaults
    }
  }
  if (storage.getItem(LEGACY_KEYS.rightClickInfo) === 'true') {
    prefs.right_click_info_dismissed = true;
    prefsMoved = true;
    report.moved.push(LEGACY_KEYS.rightClickInfo);
  }
  const consent = storage.getItem(LEGACY_KEYS.cookieConsent);
  if (consent) {
    prefs.cookie_consent = consent;
    prefsMoved = true;
    report.moved.push(LEGACY_KEYS.cookieConsent);
  }
  if (prefsMoved && fresh('prefs')) stores.prefs.doc.replace(prefs);

  if (storage.getItem(LEGACY_KEYS.syncImported)) {
    await host.backend.setMeta(SYNC_IMPORTED_FLAG, true);
    report.moved.push(LEGACY_KEYS.syncImported);
  }

  // flush rejects when the documents could not be saved: no flag then, and the next start moves them again.
  await host.flush();
  await host.backend.setMeta(LEGACY_FLAG, { at_ts_us: Date.now() * 1000, moved: report.moved, dropped: report.dropped });
  return report;
}
