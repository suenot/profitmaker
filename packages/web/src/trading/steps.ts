import { MAX_DISTANCE_STEPS, MAX_STEP_AFTER_US, type DistanceStep } from '@profitmaker/types/contract';
import { parseDecimalDraft } from './orderMath';

/**
 * A distance that changes with time (contract 1.25.0) as a form edits it and
 * as the widgets name it. The server keeps when each step starts; a form asks
 * until when each one lasts, and the last one lasts until the order ends.
 */

const SECOND_US = 1_000_000;
const UNITS = [
  ['d', 86_400 * SECOND_US],
  ['h', 3_600 * SECOND_US],
  ['m', 60 * SECOND_US],
  ['s', SECOND_US],
] as const;

/** One row of the form: the percent, and until when after the entry. */
export interface StepDraft {
  percent: string;
  until: string;
}

/** 10% for 30 seconds, 2% up to a minute, then 0.5%: what the form offers first. */
export const FIRST_STEPS: DistanceStep[] = [
  { after_us: 0, percent: 10 },
  { after_us: 30 * SECOND_US, percent: 2 },
  { after_us: 60 * SECOND_US, percent: 0.5 },
];

/** "30s", "1m 30s", "2h"; the same text reads back. */
export function durationText(us: number): string {
  const out: string[] = [];
  let left = us;
  for (const [unit, size] of UNITS) {
    const n = unit === 's' ? Number((left / size).toFixed(6)) : Math.floor(left / size);
    if (n > 0) out.push(n + unit);
    left -= n * size;
  }
  return out.join(' ') || '0s';
}

/** "30", "30s", "1m 30s", "1.5h" in microseconds; a plain number is seconds. Undefined when it is not a time. */
export function readDuration(text: string): number | undefined {
  const s = text.trim().toLowerCase().replace(',', '.');
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * SECOND_US);
  if (!/^(\d+(\.\d+)?\s*[dhms]\s*)+$/.test(s)) return undefined;
  let us = 0;
  for (const [, n, unit] of s.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)) us += Number(n) * UNITS.find(([u]) => u === unit)![1];
  return Math.round(us);
}

/** The rows of the form for steps kept by the server or in the widget config. */
export const stepDrafts = (steps: readonly DistanceStep[]): StepDraft[] =>
  steps.map((s, i) => ({ percent: String(s.percent), until: i + 1 < steps.length ? durationText(steps[i + 1]!.after_us) : '' }));

/** The rows with one more at the end, twice as long after the entry as the last one began. */
export function withStep(rows: readonly StepDraft[]): StepDraft[] {
  if (rows.length >= MAX_DISTANCE_STEPS) return [...rows];
  const began = rows.length > 1 ? readDuration(rows[rows.length - 2]!.until) : undefined;
  const until = durationText(Math.min(began ? began * 2 : 30 * SECOND_US, MAX_STEP_AFTER_US));
  return [...rows.map((r, i) => (i === rows.length - 1 ? { ...r, until } : r)), { percent: '', until: '' }];
}

/** The rows as steps of an order, or what is wrong with them. */
export function readSteps(rows: readonly StepDraft[]): DistanceStep[] | { error: string } {
  const steps: DistanceStep[] = [];
  let after_us = 0;
  for (const [i, row] of rows.entries()) {
    const percent = parseDecimalDraft(row.percent);
    if (percent === undefined || !(percent > 0)) return { error: 'enter the percent of each step' };
    steps.push({ after_us, percent });
    if (i === rows.length - 1) break;
    const until = readDuration(row.until);
    if (until === undefined) return { error: 'enter until when each step lasts, for example 30s or 5m' };
    if (until <= after_us) return { error: 'each step must last longer than the one before it' };
    if (until > MAX_STEP_AFTER_US) return { error: 'the last step must start within ' + durationText(MAX_STEP_AFTER_US) };
    after_us = until;
  }
  return steps.length ? steps : { error: 'add a step' };
}

/** "10%, 2% after 30s, 0.5% after 1m". */
export const stepsText = (steps: readonly DistanceStep[]): string => steps.map((s) => s.percent + '%' + (s.after_us > 0 ? ' after ' + durationText(s.after_us) : '')).join(', ');
