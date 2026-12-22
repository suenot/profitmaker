import { usFromMs, type Dashboard, type Group, type TsUs, type Widget, type WidgetPosition } from '@profitmaker/types/contract';

/**
 * Rows of the state tables (camelCase, Date or ISO times) as contract objects
 * (snake_case, µs). The rows come from our own database, so the mapping is
 * lenient: a missing field gets its column default.
 */

type Row = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** A Date, an ISO string or epoch ms as µs (database times are whole ms). */
export function timeUs(v: unknown): TsUs {
  if (v instanceof Date) return usFromMs(v.getTime());
  if (typeof v === 'string') {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return usFromMs(ms);
  }
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return usFromMs(v);
  return usFromMs(0);
}

const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function toPosition(v: unknown): WidgetPosition {
  const p = object(v);
  const z = p.zIndex ?? p.z_index;
  return {
    x: num(p.x, 0),
    y: num(p.y, 0),
    width: Math.max(0, num(p.width, 0)),
    height: Math.max(0, num(p.height, 0)),
    ...(typeof z === 'number' && Number.isInteger(z) ? { z_index: z } : {}),
  };
}

/** A contract position as the database stores it. */
export function fromPosition(p: WidgetPosition): Record<string, number> {
  return { x: p.x, y: p.y, width: p.width, height: p.height, ...(p.z_index === undefined ? {} : { zIndex: p.z_index }) };
}

export function toDashboard(row: Row): Dashboard {
  return {
    id: String(row.id),
    title: String(row.title ?? ''),
    description: str(row.description),
    is_default: row.isDefault === true,
    layout: object(row.layout),
    created_ts_us: timeUs(row.createdAt),
    updated_ts_us: timeUs(row.updatedAt),
  };
}

export function toWidget(row: Row): Widget {
  return {
    id: String(row.id),
    dashboard_id: String(row.dashboardId),
    type: String(row.type),
    default_title: String(row.defaultTitle ?? row.type ?? ''),
    user_title: str(row.userTitle),
    position: toPosition(row.position),
    pre_collapse_position: row.preCollapsePosition ? toPosition(row.preCollapsePosition) : null,
    config: object(row.config),
    group_id: str(row.groupId),
    show_group_selector: row.showGroupSelector !== false,
    is_visible: row.isVisible !== false,
    is_minimized: row.isMinimized === true,
    created_ts_us: timeUs(row.createdAt),
    updated_ts_us: timeUs(row.updatedAt),
  };
}

/**
 * A change of the terminal state for the stream: the row as the contract
 * object (`Dashboard`, `Widget`, `Group`), a setting as `{ key, value }`.
 * Anything else goes out as `{ id }` only: a row can hold more than pages may see.
 */
export function toContractEvent<E extends { domain: string; id: string; data: unknown }>(event: E): E {
  const row = object(event.data);
  switch (event.domain) {
    case 'dashboard':
      return { ...event, data: toDashboard(row) };
    case 'widget':
      return { ...event, data: toWidget(row) };
    case 'group':
      return { ...event, data: toGroup(row) };
    case 'settings':
      return { ...event, data: { key: typeof row.key === 'string' ? row.key : event.id, value: row.value ?? null } };
    case 'conditional_order':
      // Already a ConditionalOrder (services/conditional.ts toConditionalOrder).
      return event;
    default:
      return { ...event, data: { id: event.id } };
  }
}

export function toGroup(row: Row): Group {
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    color: String(row.color ?? 'transparent'),
    trading_pair: str(row.tradingPair),
    account: str(row.account),
    exchange: str(row.exchange),
    market: str(row.market),
    description: str(row.description),
    created_ts_us: timeUs(row.createdAt),
    updated_ts_us: timeUs(row.updatedAt),
  };
}
