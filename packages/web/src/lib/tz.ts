/**
 * Time zones of the status-bar clock (from the MarketMaker design system's
 * timezone toggle). offset is in hours; null is the browser's own zone.
 */
export const TZ_OPTIONS = [
  { value: 'utc', label: 'UTC', offset: 0 },
  { value: 'local', label: 'LOC', offset: null },
  { value: 'utc+1', label: '+1', offset: 1 },
  { value: 'utc+2', label: '+2', offset: 2 },
  { value: 'utc+3', label: '+3', offset: 3 },
  { value: 'utc+4', label: '+4', offset: 4 },
  { value: 'utc+5', label: '+5', offset: 5 },
  { value: 'utc+5.5', label: '+5:30', offset: 5.5 },
  { value: 'utc+6', label: '+6', offset: 6 },
  { value: 'utc+7', label: '+7', offset: 7 },
  { value: 'utc+8', label: '+8', offset: 8 },
  { value: 'utc+9', label: '+9', offset: 9 },
  { value: 'utc+10', label: '+10', offset: 10 },
  { value: 'utc+12', label: '+12', offset: 12 },
  { value: 'utc-5', label: '-5', offset: -5 },
  { value: 'utc-6', label: '-6', offset: -6 },
  { value: 'utc-7', label: '-7', offset: -7 },
  { value: 'utc-8', label: '-8', offset: -8 },
] as const;

export type TzValue = (typeof TZ_OPTIONS)[number]['value'];

export function isTzValue(v: unknown): v is TzValue {
  return typeof v === 'string' && TZ_OPTIONS.some((o) => o.value === v);
}
