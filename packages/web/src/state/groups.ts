import type { Group } from '@profitmaker/types/contract';
import { reconcile } from 'solid-js';
import type { DocHost } from '../persist/host';
import { isRow, sanitizeGroup } from './sanitize';

/** Instrument groups and the one picked in the group menu. */
export interface GroupsDoc {
  groups: Group[];
  selected_group_id: string | null;
}

export const GROUPS_VERSION = 1;

/** The transparent group is the default context: no color label. */
export const transparentOf = (groups: readonly Group[]) => groups.find((g) => g.color === 'transparent');

export function pickSelected(groups: readonly Group[], wanted: string | null): string | null {
  if (wanted && groups.some((g) => g.id === wanted)) return wanted;
  return transparentOf(groups)?.id ?? groups[0]?.id ?? null;
}

export function loadGroups(data: unknown, version: number): GroupsDoc | undefined {
  if (version !== GROUPS_VERSION || !isRow(data)) return undefined;
  const groups = Array.isArray(data.groups) ? data.groups.flatMap((g) => sanitizeGroup(g) ?? []) : [];
  const selected = typeof data.selected_group_id === 'string' ? data.selected_group_id : null;
  return { groups, selected_group_id: pickSelected(groups, selected) };
}

export type Groups = ReturnType<typeof createGroups>;

export function createGroups(host: DocHost) {
  const doc = host.define<GroupsDoc>({
    name: 'groups',
    version: GROUPS_VERSION,
    initial: () => ({ groups: [], selected_group_id: null }),
    load: loadGroups,
  });
  const state = doc.state;
  return {
    doc,
    state,
    get: (id: string | null | undefined) => (id ? state.groups.find((g) => g.id === id) : undefined),
    transparent: () => transparentOf(state.groups),
    /** The group a widget follows: its own, else the selected one, else the transparent one. */
    of: (w: { group_id: string | null }) => state.groups.find((g) => g.id === (w.group_id ?? state.selected_group_id)) ?? transparentOf(state.groups),
    setAll(groups: Group[]) {
      doc.update((d) => {
        reconcile({ groups, selected_group_id: pickSelected(groups, d.selected_group_id) }, 'id')(d);
      });
    },
    upsert(next: Group) {
      doc.update((d) => {
        const current = d.groups.find((g) => g.id === next.id);
        if (current) reconcile(next, 'id')(current);
        else d.groups.push(next);
        if (!d.selected_group_id) d.selected_group_id = pickSelected(d.groups, null);
      });
    },
    remove(id: string) {
      doc.update((d) => {
        const i = d.groups.findIndex((g) => g.id === id);
        if (i !== -1) d.groups.splice(i, 1);
        if (d.selected_group_id === id) d.selected_group_id = pickSelected(d.groups, null);
      });
    },
    select(id: string) {
      doc.update((d) => {
        if (d.groups.some((g) => g.id === id)) d.selected_group_id = id;
      });
    },
    rename(from: string, to: string) {
      if (from === to) return;
      doc.update((d) => {
        const g = d.groups.find((x) => x.id === from);
        if (g) g.id = to;
        if (d.selected_group_id === from) d.selected_group_id = to;
      });
    },
  };
}
