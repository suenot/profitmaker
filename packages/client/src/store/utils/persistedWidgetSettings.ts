import type { PersistOptions } from 'zustand/middleware';

/**
 * Shared persistence for the per-widget settings stores (#118).
 *
 * Saved settings come back from localStorage written by an older build, or
 * from the sync bridge, so nothing read from there is trusted:
 * - every known key is checked (its guard, or the type of its default); a
 *   missing or bad value falls back, so a field added later reads its default
 *   instead of `undefined`;
 * - unknown keys and malformed entries are dropped;
 * - reads never write: a widget with no saved entry gets one cached default
 *   entry per id, so selectors stay referentially stable and no `set()` runs
 *   during render.
 */

/** Bump when the saved shape changes; add the step to `migrate` below. */
export const WIDGET_SETTINGS_VERSION = 1;

export interface WidgetSettingsEntry<S> {
  widgetId: string;
  settings: S;
}

export type SettingsGuards<S> = { [K in keyof S]?: (value: unknown) => boolean };

/** Guard for a string union: accepts only the listed values. */
export const oneOf =
  (...values: readonly string[]) =>
  (value: unknown): boolean =>
    typeof value === 'string' && values.includes(value);

function sameType(value: unknown, reference: unknown): boolean {
  if (typeof value !== typeof reference) return false;
  return typeof value !== 'number' || Number.isFinite(value);
}

/**
 * Takes each key of `base` from `raw` when it passes its guard (default: same
 * type as in `base`, finite for numbers) and keeps `base`'s value otherwise.
 * Keys that `base` does not have are ignored.
 */
export function sanitizeSettings<S extends object>(raw: unknown, base: S, guards: SettingsGuards<S> = {}): S {
  const out = { ...base };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const source = raw as Record<string, unknown>;
  for (const key of Object.keys(base) as Array<keyof S & string>) {
    if (!(key in source)) continue;
    const value = source[key];
    const guard = guards[key] ?? ((v: unknown) => sameType(v, base[key]));
    if (guard(value)) out[key] = value as S[keyof S & string];
  }
  return out;
}

/** Rebuilds the widgets map from its saved `[widgetId, entry]` pairs, dropping anything malformed. */
export function reviveWidgetEntries<S extends object>(
  raw: unknown,
  defaults: S,
  guards?: SettingsGuards<S>,
): Map<string, WidgetSettingsEntry<S>> {
  const widgets = new Map<string, WidgetSettingsEntry<S>>();
  if (!Array.isArray(raw)) return widgets;
  for (const pair of raw) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [widgetId, entry] = pair as [unknown, unknown];
    if (typeof widgetId !== 'string' || widgetId === '' || !entry || typeof entry !== 'object') continue;
    const settings = sanitizeSettings((entry as { settings?: unknown }).settings, defaults, guards);
    widgets.set(widgetId, { widgetId, settings });
  }
  return widgets;
}

/** One default entry per widget id, created once, so repeated reads return the same object. */
export function defaultEntryFactory<S extends object>(defaults: S): (widgetId: string) => WidgetSettingsEntry<S> {
  const cache = new Map<string, WidgetSettingsEntry<S>>();
  return (widgetId) => {
    let entry = cache.get(widgetId);
    if (!entry) {
      entry = { widgetId, settings: { ...defaults } };
      cache.set(widgetId, entry);
    }
    return entry;
  };
}

type SavedWidgets<S> = { widgets: Array<[string, WidgetSettingsEntry<S>]> };

/** Persist options shared by the settings stores: versioned, validated on rehydrate. */
export function widgetSettingsPersistOptions<S extends object, T extends { widgets: Map<string, WidgetSettingsEntry<S>> }>(
  name: string,
  defaults: S,
  guards?: SettingsGuards<S>,
): PersistOptions<T, SavedWidgets<S>> {
  return {
    name,
    version: WIDGET_SETTINGS_VERSION,
    partialize: (state) => ({ widgets: Array.from(state.widgets.entries()) }),
    // v0 (unversioned, before #118) has the same shape; `merge` validates it.
    migrate: (persisted) => persisted as SavedWidgets<S>,
    merge: (persisted, current) => {
      const raw = (persisted as Partial<SavedWidgets<S>> | undefined)?.widgets;
      if (raw === undefined) return current;
      return { ...current, widgets: reviveWidgetEntries(raw, defaults, guards) };
    },
  };
}
