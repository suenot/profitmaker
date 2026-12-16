import {
  DashboardSchema,
  WidgetSchema,
  type Dashboard,
  type DashboardStoreState,
  type Widget,
} from '../types/dashboard';

export interface SalvageReport {
  state: DashboardStoreState;
  droppedDashboards: number;
  droppedWidgets: number;
  /** One line per dropped item: where it was and what zod rejected. */
  details: string[];
}

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/**
 * Fill fields older or server-shaped entries may lack. `title` is deprecated
 * but still required by the schema, so it falls back to the other title fields.
 */
function normalizeWidget(w: Raw): Raw {
  const title = str(w.title) ?? str(w.userTitle) ?? str(w.defaultTitle) ?? str(w.type) ?? 'Widget';
  return { ...w, title, defaultTitle: str(w.defaultTitle) ?? title };
}

function normalizeDashboard(d: Raw, widgets: Widget[]): Raw {
  const now = new Date().toISOString();
  return {
    ...d,
    title: str(d.title) ?? 'Dashboard',
    widgets,
    layout: isObject(d.layout) ? { gridSize: { width: 1920, height: 1080 }, ...d.layout } : { gridSize: { width: 1920, height: 1080 } },
    createdAt: str(d.createdAt) ?? now,
    updatedAt: str(d.updatedAt) ?? now,
  };
}

function issue(error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): string {
  const first = error.issues[0];
  return first ? `${first.path.map(String).join('.') || '(root)'}: ${first.message}` : 'invalid';
}

/**
 * Recover what can be recovered from a persisted dashboard store that failed
 * the all-or-nothing schema parse: invalid widgets are dropped one by one and
 * a dashboard is dropped only when it is unusable itself. Returns null when
 * there is nothing persisted to recover (first run, or not a store object).
 */
export function salvageDashboardState(persisted: unknown): SalvageReport | null {
  if (!isObject(persisted) || !Array.isArray(persisted.dashboards)) return null;

  const details: string[] = [];
  let droppedWidgets = 0;
  let droppedDashboards = 0;
  const dashboards: Dashboard[] = [];

  persisted.dashboards.forEach((rawDashboard, di) => {
    if (!isObject(rawDashboard) || !str(rawDashboard.id)) {
      droppedDashboards++;
      details.push(`dashboards[${di}]: no id`);
      return;
    }
    const where = `dashboard "${str(rawDashboard.title) ?? rawDashboard.id}"`;
    const widgets: Widget[] = [];
    const rawWidgets = Array.isArray(rawDashboard.widgets) ? rawDashboard.widgets : [];
    rawWidgets.forEach((rawWidget, wi) => {
      const parsed = isObject(rawWidget) ? WidgetSchema.safeParse(normalizeWidget(rawWidget)) : null;
      if (parsed?.success) {
        widgets.push(parsed.data);
      } else {
        droppedWidgets++;
        const kind = isObject(rawWidget) ? str(rawWidget.type) ?? '?' : typeof rawWidget;
        details.push(`${where} widgets[${wi}] (${kind}): ${parsed ? issue(parsed.error) : 'not an object'}`);
      }
    });
    const parsed = DashboardSchema.safeParse(normalizeDashboard(rawDashboard, widgets));
    if (parsed.success) {
      dashboards.push(parsed.data);
    } else {
      droppedDashboards++;
      droppedWidgets += widgets.length;
      details.push(`${where}: ${issue(parsed.error)}`);
    }
  });

  const wanted = str(persisted.activeDashboardId);
  const activeDashboardId = dashboards.some((d) => d.id === wanted) ? wanted : dashboards[0]?.id;
  return { state: { dashboards, activeDashboardId }, droppedDashboards, droppedWidgets, details };
}

/** localStorage key holding the raw saved workspace from before a salvage. */
export const DASHBOARD_BACKUP_KEY = 'dashboard-store.backup';
