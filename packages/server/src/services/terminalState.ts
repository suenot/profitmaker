import { repos } from '../db';
import type { DashboardPatch, DashboardRow, GroupPatch, GroupRow, NewDashboard, NewGroup, NewWidget, WidgetPatch, WidgetRow } from '../db';
import { ContractError } from '../market/errors';
import { emitStateChanged, type StateAction, type StateDomain } from './stateEvents';
import { getOptionalUserSettingDefault } from './userSettings';

/**
 * The user's terminal: dashboards, widgets, groups and settings. Every read and
 * write checks that the row is the user's, and every write tells the user's
 * open pages (state:changed). The commands of handlers.ts are its only callers.
 */

/** Who writes, and the page it came from (X-Client-Id), so that page can ignore its own echo. */
export interface Actor {
  userId: string;
  clientId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Every id here is a UUID. Postgres fails the whole query on anything else, so other ids never reach it. */
const isId = (id: string): boolean => UUID_RE.test(id);

const notFound = (what: string) => ContractError.of('NOT_FOUND', `${what} not found`);

function changed(actor: Actor, domain: StateDomain, action: StateAction, id: string, data: unknown): void {
  emitStateChanged({ userId: actor.userId, domain, action, id, data, origin: actor.clientId });
}

// --- dashboards ---------------------------------------------------------------

export const listDashboards = (actor: Actor): Promise<DashboardRow[]> => repos.dashboards.list(actor.userId);

export async function getDashboard(actor: Actor, id: string): Promise<{ dashboard: DashboardRow; widgets: WidgetRow[] }> {
  const dashboard = isId(id) ? await repos.dashboards.get(actor.userId, id) : null;
  if (!dashboard) throw notFound('Dashboard');
  return { dashboard, widgets: await repos.widgets.list(id) };
}

export async function createDashboard(actor: Actor, values: Pick<NewDashboard, 'title'> & DashboardPatch): Promise<DashboardRow> {
  const row = await repos.dashboards.create({ layout: {}, isDefault: false, ...values, userId: actor.userId });
  changed(actor, 'dashboard', 'created', row.id, row);
  return row;
}

export async function updateDashboard(actor: Actor, id: string, patch: DashboardPatch): Promise<DashboardRow> {
  const row = isId(id) ? await repos.dashboards.update(actor.userId, id, patch) : null;
  if (!row) throw notFound('Dashboard');
  changed(actor, 'dashboard', 'updated', row.id, row);
  return row;
}

export async function deleteDashboard(actor: Actor, id: string): Promise<void> {
  const row = isId(id) ? await repos.dashboards.delete(actor.userId, id) : null;
  if (!row) throw notFound('Dashboard');
  changed(actor, 'dashboard', 'deleted', row.id, row);
}

// --- widgets ------------------------------------------------------------------

async function ownDashboard(actor: Actor, id: string): Promise<void> {
  if (!isId(id) || !(await repos.dashboards.owns(actor.userId, id))) throw ContractError.of('FORBIDDEN', 'Not your dashboard');
}

/** The widget, when it sits on one of the user's dashboards. */
export async function getWidget(actor: Actor, id: string): Promise<WidgetRow> {
  const row = isId(id) ? await repos.widgets.get(id) : null;
  if (!row) throw notFound('Widget');
  if (!(await repos.dashboards.owns(actor.userId, row.dashboardId))) throw ContractError.of('FORBIDDEN', 'Not your widget');
  return row;
}

export async function listWidgets(actor: Actor, dashboardId: string): Promise<WidgetRow[]> {
  await ownDashboard(actor, dashboardId);
  return repos.widgets.list(dashboardId);
}

export async function addWidget(
  actor: Actor,
  values: Omit<NewWidget, 'defaultTitle' | 'isMinimized'> & { defaultTitle?: string },
): Promise<WidgetRow> {
  await ownDashboard(actor, values.dashboardId);
  const row = await repos.widgets.create({
    config: {},
    showGroupSelector: true,
    isVisible: true,
    isMinimized: false,
    ...values,
    defaultTitle: values.defaultTitle || values.type,
  });
  changed(actor, 'widget', 'created', row.id, row);
  return row;
}

export async function updateWidget(actor: Actor, id: string, patch: WidgetPatch): Promise<WidgetRow> {
  await getWidget(actor, id);
  const row = await repos.widgets.update(id, patch);
  if (!row) throw notFound('Widget');
  changed(actor, 'widget', 'updated', row.id, row);
  return row;
}

/**
 * Write many frames with one ownership query and one UPDATE, however many
 * widgets move (#95). Widgets that are not the user's are skipped; of two frames
 * for one widget the last wins.
 */
export async function setWidgetFrames(actor: Actor, frames: ReadonlyArray<{ id: string; position: unknown }>): Promise<WidgetRow[]> {
  const byId = new Map<string, unknown>();
  for (const f of frames) if (isId(f.id)) byId.set(f.id.toLowerCase(), f.position);
  if (byId.size === 0) return [];
  const owned = await repos.widgets.ownedIds(actor.userId, [...byId.keys()]);
  if (owned.length === 0) return [];
  const rows = await repos.widgets.setPositions(Object.fromEntries(owned.map((id) => [id, byId.get(id.toLowerCase())])));
  for (const row of rows) changed(actor, 'widget', 'updated', row.id, row);
  return rows;
}

export async function removeWidget(actor: Actor, id: string): Promise<void> {
  const row = await getWidget(actor, id);
  await repos.widgets.delete(id);
  changed(actor, 'widget', 'deleted', row.id, row);
}

// --- groups -------------------------------------------------------------------

export const listGroups = (actor: Actor): Promise<GroupRow[]> => repos.groups.list(actor.userId);

export async function createGroup(actor: Actor, values: Pick<NewGroup, 'name'> & GroupPatch): Promise<GroupRow> {
  const row = await repos.groups.create({ color: 'transparent', ...values, userId: actor.userId });
  changed(actor, 'group', 'created', row.id, row);
  return row;
}

export async function updateGroup(actor: Actor, id: string, patch: GroupPatch): Promise<GroupRow> {
  const row = isId(id) ? await repos.groups.update(actor.userId, id, patch) : null;
  if (!row) throw notFound('Group');
  changed(actor, 'group', 'updated', row.id, row);
  return row;
}

export async function deleteGroup(actor: Actor, id: string): Promise<void> {
  if (!isId(id) || !(await repos.groups.get(actor.userId, id))) throw notFound('Group');
  // The widgets first: a stop in between leaves an empty group, never a widget bound to nothing.
  for (const w of await repos.widgets.leaveGroup(actor.userId, id)) changed(actor, 'widget', 'updated', w.id, w);
  const row = await repos.groups.delete(actor.userId, id);
  if (!row) throw notFound('Group');
  changed(actor, 'group', 'deleted', row.id, row);
}

// --- settings -----------------------------------------------------------------

export async function listSettings(actor: Actor): Promise<Record<string, unknown>> {
  return Object.fromEntries((await repos.settings.list(actor.userId)).map((s) => [s.key, s.value]));
}

/** The stored value, or the setting's default; null when it has neither. */
export async function getSetting(actor: Actor, key: string): Promise<unknown> {
  const row = await repos.settings.get(actor.userId, key);
  if (row) return row.value;
  const fallback = getOptionalUserSettingDefault(key);
  return fallback.defined ? fallback.value : null;
}

export async function setSetting(actor: Actor, key: string, value: unknown): Promise<void> {
  const { created } = await repos.settings.put(actor.userId, key, value);
  changed(actor, 'settings', created ? 'created' : 'updated', key, { key, value });
}

export async function deleteSetting(actor: Actor, key: string): Promise<void> {
  await repos.settings.delete(actor.userId, key);
  changed(actor, 'settings', 'deleted', key, { key });
}
