import { describe, expect, it } from 'vitest';
import { DashboardStoreStateSchema } from '../types/dashboard';
import { salvageDashboardState } from './dashboardSalvage';

const pos = { x: 0, y: 0, width: 300, height: 200 };
const widget = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'chart',
  title: 'Chart',
  defaultTitle: 'Chart',
  position: pos,
  config: {},
  ...extra,
});
const dashboard = (id: string, widgets: unknown[], extra: Record<string, unknown> = {}) => ({
  id,
  title: `Board ${id}`,
  widgets,
  layout: { gridSize: { width: 1920, height: 1080 }, snapToGrid: true, gridStep: 10 },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('salvageDashboardState (#79)', () => {
  it('returns null when nothing usable was persisted', () => {
    expect(salvageDashboardState(undefined)).toBeNull();
    expect(salvageDashboardState({ dashboards: 'x' })).toBeNull();
  });

  it('drops only the invalid widget and keeps the rest of the workspace', () => {
    const persisted = {
      dashboards: [
        dashboard('a', [widget('w1'), widget('w2', { position: 'broken' }), widget('w3')]),
        dashboard('b', [widget('w4')]),
      ],
      activeDashboardId: 'b',
    };
    expect(DashboardStoreStateSchema.safeParse(persisted).success).toBe(false);
    const r = salvageDashboardState(persisted)!;
    expect(r.state.dashboards.map((d) => d.id)).toEqual(['a', 'b']);
    expect(r.state.dashboards[0].widgets.map((w) => w.id)).toEqual(['w1', 'w3']);
    expect(r.droppedWidgets).toBe(1);
    expect(r.droppedDashboards).toBe(0);
    expect(r.details[0]).toMatch(/widgets\[1\] \(chart\): position/);
    expect(r.state.activeDashboardId).toBe('b');
  });

  it('fills the deprecated widget title and missing dashboard dates', () => {
    const { title: _t, ...noTitle } = widget('w1', { userTitle: 'My chart' });
    const { createdAt: _c, updatedAt: _u, ...noDates } = dashboard('a', [noTitle]);
    const r = salvageDashboardState({ dashboards: [noDates] })!;
    expect(r.droppedWidgets).toBe(0);
    expect(r.state.dashboards[0].widgets[0].title).toBe('My chart');
    expect(typeof r.state.dashboards[0].createdAt).toBe('string');
  });

  it('drops a dashboard without an id and moves the active id to a kept one', () => {
    const r = salvageDashboardState({
      dashboards: [{ title: 'no id', widgets: [] }, dashboard('b', [])],
      activeDashboardId: 'gone',
    })!;
    expect(r.droppedDashboards).toBe(1);
    expect(r.state.dashboards.map((d) => d.id)).toEqual(['b']);
    expect(r.state.activeDashboardId).toBe('b');
  });
});
