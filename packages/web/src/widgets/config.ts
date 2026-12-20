/**
 * Widget settings live in the widget's `config` (contract: a JSON object), so
 * they are saved on the server and reach other tabs and MCP like any other
 * widget change. Reading checks every field: a missing, older or foreign value
 * falls back to the default instead of breaking the widget.
 */

/** Reads one saved value: the value when it is valid, the fallback otherwise. */
export type Reader<T> = (raw: unknown, fallback: T) => T;

export const bool: Reader<boolean> = (raw, fallback) => (typeof raw === 'boolean' ? raw : fallback);

export const text: Reader<string> = (raw, fallback) => (typeof raw === 'string' ? raw : fallback);

export const oneOf =
  <T extends string | number>(values: readonly T[]): Reader<T> =>
  (raw, fallback) =>
    values.includes(raw as T) ? (raw as T) : fallback;

export const number =
  (min = -Infinity, max = Infinity): Reader<number> =>
  (raw, fallback) =>
    typeof raw === 'number' && Number.isFinite(raw) && raw >= min && raw <= max ? raw : fallback;

export type Schema<T> = { [K in keyof T]-?: Reader<T[K]> };

/** The saved config read field by field over the defaults. */
export function readConfig<T extends object>(raw: Readonly<Record<string, unknown>> | null | undefined, defaults: T, schema: Schema<T>): T {
  const out = { ...defaults };
  for (const key of Object.keys(schema) as (keyof T & string)[]) out[key] = schema[key](raw?.[key], defaults[key]);
  return out;
}

/** A plain JSON copy: a config leaves the page as data, never as a store proxy. */
export function plain<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}
