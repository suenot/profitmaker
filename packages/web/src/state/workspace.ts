import type { Dashboard, DashboardWithWidgets, Widget, WidgetPosition } from '@profitmaker/types/contract';
import { reconcile } from 'solid-js';
import type { DocHost } from '../persist/host';
import { isRow, sanitizeDashboard } from './sanitize';

/** Dashboards (terminal tabs) with their widgets, and the tab on screen. */
export interface WorkspaceDoc {
  dashboards: DashboardWithWidgets[];
  active_dashboard_id: string | null;
}

export const WORKSPACE_VERSION = 1;

export function loadWorkspace(data: unknown, version: number): WorkspaceDoc | undefined {
  if (version !== WORKSPACE_VERSION || !isRow(data)) return undefined;
  const dashboards = Array.isArray(data.dashboards) ? data.dashboards.flatMap((d) => sanitizeDashboard(d) ?? []) : [];
  const active = typeof data.active_dashboard_id === 'string' ? data.active_dashboard_id : null;
  return { dashboards, active_dashboard_id: pickActive(dashboards, active) };
}

/** The tab to show: the asked one if it exists, else the default one, else the first. */
export function pickActive(dashboards: readonly Dashboard[], wanted: string | null): string | null {
  if (wanted && dashboards.some((d) => d.id === wanted)) return wanted;
  return dashboards.find((d) => d.is_default)?.id ?? dashboards[0]?.id ?? null;
}

export type Workspace = ReturnType<typeof createWorkspace>;

export function createWorkspace(host: DocHost) {
  const doc = host.define<WorkspaceDoc>({
    name: 'workspace',
    version: WORKSPACE_VERSION,
    initial: () => ({ dashboards: [], active_dashboard_id: null }),
    load: loadWorkspace,
  });
  const state = doc.state;

  const findWidget = (draft: WorkspaceDoc, widgetId: string): Widget | undefined => {
    for (const d of draft.dashboards) {
      const w = d.widgets.find((x) => x.id === widgetId);
      if (w) return w;
    }
    return undefined;
  };

  const widget = (widgetId: string): Widget | undefined => {
    for (const d of state.dashboards) {
      const w = d.widgets.find((x) => x.id === widgetId);
      if (w) return w;
    }
    return undefined;
  };

  return {
    doc,
    state,
    widget,
    /** The dashboard on screen. */
    active: (): DashboardWithWidgets | undefined => state.dashboards.find((d) => d.id === state.active_dashboard_id),
    dashboard: (id: string) => state.dashboards.find((d) => d.id === id),
    setActive(id: string) {
      doc.update((d) => {
        if (d.dashboards.some((x) => x.id === id)) d.active_dashboard_id = id;
      });
    },
    /** The server's dashboards replace the local copy; the tab on screen stays when it still exists. */
    setAll(dashboards: DashboardWithWidgets[]) {
      doc.update((d) => {
        reconcile({ dashboards, active_dashboard_id: pickActive(dashboards, d.active_dashboard_id) }, 'id')(d);
      });
    },
    /** A created or changed dashboard; its widgets stay as they are. */
    upsertDashboard(next: Dashboard) {
      doc.update((d) => {
        const current = d.dashboards.find((x) => x.id === next.id);
        if (!current) {
          d.dashboards.push({ ...next, widgets: [] });
          return;
        }
        current.title = next.title;
        current.description = next.description;
        current.is_default = next.is_default;
        current.layout = next.layout;
        current.created_ts_us = next.created_ts_us;
        current.updated_ts_us = next.updated_ts_us;
      });
    },
    removeDashboard(id: string) {
      doc.update((d) => {
        const i = d.dashboards.findIndex((x) => x.id === id);
        if (i !== -1) d.dashboards.splice(i, 1);
        if (d.active_dashboard_id === id) d.active_dashboard_id = pickActive(d.dashboards, null);
      });
    },
    /** A created or changed widget, put on its dashboard. */
    upsertWidget(next: Widget) {
      doc.update((d) => {
        const dash = d.dashboards.find((x) => x.id === next.dashboard_id);
        if (!dash) return;
        const i = dash.widgets.findIndex((x) => x.id === next.id);
        if (i === -1) dash.widgets.push(next);
        else reconcile(next, 'id')(dash.widgets[i]!);
      });
    },
    /** Change one widget in place; returns false when there is no such widget. */
    patchWidget(widgetId: string, fn: (w: Widget) => void): boolean {
      let found = false;
      doc.update((d) => {
        const w = findWidget(d, widgetId);
        if (!w) return;
        found = true;
        fn(w);
      });
      return found;
    },
    removeWidget(widgetId: string) {
      doc.update((d) => {
        for (const dash of d.dashboards) {
          const i = dash.widgets.findIndex((x) => x.id === widgetId);
          if (i !== -1) {
            dash.widgets.splice(i, 1);
            return;
          }
        }
      });
    },
    /** New frames for several widgets; leaves are written, so other readers of a widget do not rerun. */
    setFrames(frames: ReadonlyArray<{ widget_id: string; position: WidgetPosition }>) {
      doc.update((d) => {
        for (const f of frames) {
          const w = findWidget(d, f.widget_id);
          if (!w) continue;
          w.position.x = f.position.x;
          w.position.y = f.position.y;
          w.position.width = f.position.width;
          w.position.height = f.position.height;
          if (f.position.z_index === undefined) delete w.position.z_index;
          else w.position.z_index = f.position.z_index;
        }
      });
    },
    /**
     * Puts a widget above the others of its dashboard (highest z-index + 1),
     * deciding on the latest frames; returns its new frame, or null when it
     * already was on top or does not exist.
     */
    raise(widgetId: string): WidgetPosition | null {
      let raised: WidgetPosition | null = null;
      doc.update((d) => {
        const dash = d.dashboards.find((x) => x.widgets.some((w) => w.id === widgetId));
        const w = dash?.widgets.find((x) => x.id === widgetId);
        if (!dash || !w) return;
        const top = Math.max(0, ...dash.widgets.filter((x) => x.id !== widgetId).map((x) => x.position.z_index ?? 1));
        if ((w.position.z_index ?? 1) > top) return;
        w.position.z_index = top + 1;
        raised = { ...w.position };
      });
      return raised;
    },
    /** An optimistic id became the server's id. */
    renameDashboard(from: string, to: string) {
      if (from === to) return;
      doc.update((d) => {
        const dash = d.dashboards.find((x) => x.id === from);
        if (!dash) return;
        dash.id = to;
        for (const w of dash.widgets) w.dashboard_id = to;
        if (d.active_dashboard_id === from) d.active_dashboard_id = to;
      });
    },
    renameWidget(from: string, to: string) {
      if (from === to) return;
      doc.update((d) => {
        const w = findWidget(d, from);
        if (w) w.id = to;
      });
    },
  };
}
