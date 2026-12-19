import type { Dashboard, DashboardWithWidgets, Group, Widget, WidgetPosition } from '@profitmaker/types/contract';
import { GroupColors, type GroupColor } from '@profitmaker/types/group-colors';
import { asUs, type TsUs } from '../lib/time';

/**
 * Saved state is read leniently: a broken item is dropped on its own, the
 * rest is kept (the React client salvaged its workspace the same way).
 */

type Row = Record<string, unknown>;

export const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const timeUs = (v: unknown): TsUs => asUs(finite(v) && v >= 0 ? v : 0);

export function sanitizePosition(v: unknown): WidgetPosition | undefined {
  if (!isRow(v)) return undefined;
  const { x, y, width, height } = v;
  if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return undefined;
  const z = v.z_index ?? v.zIndex;
  return {
    x,
    y,
    width: Math.max(0, width),
    height: Math.max(0, height),
    ...(finite(z) && Number.isInteger(z) ? { z_index: z } : {}),
  };
}

export function sanitizeWidget(v: unknown, dashboardId: string): Widget | undefined {
  if (!isRow(v)) return undefined;
  const id = str(v.id);
  const type = str(v.type);
  const position = sanitizePosition(v.position);
  if (!id || !type || !position) return undefined;
  return {
    id,
    dashboard_id: dashboardId,
    type,
    default_title: str(v.default_title) ?? type,
    user_title: str(v.user_title),
    position,
    pre_collapse_position: sanitizePosition(v.pre_collapse_position) ?? null,
    config: isRow(v.config) ? v.config : {},
    group_id: str(v.group_id),
    show_group_selector: v.show_group_selector !== false,
    is_visible: v.is_visible !== false,
    is_minimized: v.is_minimized === true,
    created_ts_us: timeUs(v.created_ts_us),
    updated_ts_us: timeUs(v.updated_ts_us),
  };
}

export function sanitizeDashboard(v: unknown): DashboardWithWidgets | undefined {
  if (!isRow(v)) return undefined;
  const id = str(v.id);
  if (!id) return undefined;
  const widgets = Array.isArray(v.widgets) ? v.widgets.flatMap((w) => sanitizeWidget(w, id) ?? []) : [];
  const dashboard: Dashboard = {
    id,
    title: str(v.title) ?? 'Dashboard',
    description: str(v.description),
    is_default: v.is_default === true,
    layout: isRow(v.layout) ? v.layout : {},
    created_ts_us: timeUs(v.created_ts_us),
    updated_ts_us: timeUs(v.updated_ts_us),
  };
  return { ...dashboard, widgets };
}

export function coerceColor(v: unknown): GroupColor {
  return (GroupColors as readonly unknown[]).includes(v) ? (v as GroupColor) : 'transparent';
}

export function sanitizeGroup(v: unknown): Group | undefined {
  if (!isRow(v)) return undefined;
  const id = str(v.id);
  if (!id) return undefined;
  return {
    id,
    name: str(v.name) ?? '',
    color: coerceColor(v.color),
    trading_pair: str(v.trading_pair),
    account: str(v.account),
    exchange: str(v.exchange),
    market: str(v.market),
    description: str(v.description),
    created_ts_us: timeUs(v.created_ts_us),
    updated_ts_us: timeUs(v.updated_ts_us),
  };
}
