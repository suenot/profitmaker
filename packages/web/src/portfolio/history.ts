/**
 * Portfolio history for the balance footer (ported from the React client's
 * portfolioHistory): a snapshot of the total USD value once an hour while the
 * terminal is open, and today's change against the last value before local
 * midnight. Times are integer µs, taken from Date.now(), so their last three
 * digits are zero.
 */

export const US_PER_MS = 1_000;
export const HOUR_US = 3_600 * 1_000_000;
/** One snapshot per this interval while the page is open. */
export const SNAPSHOT_INTERVAL_US = HOUR_US;
/** Snapshots older than this are pruned when a new one is written. */
export const SNAPSHOT_RETENTION_US = 90 * 24 * HOUR_US;
/** A balance read older than this is read again before a snapshot is taken. */
export const BALANCE_MAX_AGE_MS = 5 * 60_000;

export interface PortfolioSnapshot {
  ts_us: number;
  total_usd: number;
}

export interface DayChange {
  change: number;
  /** Percent of the baseline; undefined when the baseline was 0. */
  pct?: number;
  /** ts_us of the snapshot the change is measured from. */
  since_us: number;
}

export const nowUs = (nowMs = Date.now()): number => Math.round(nowMs) * US_PER_MS;

/** True when no snapshot was taken in the last interval. */
export const isSnapshotDue = (lastTsUs: number | undefined, atUs: number): boolean => lastTsUs === undefined || atUs - lastTsUs >= SNAPSHOT_INTERVAL_US;

/** Local midnight of the day that holds atUs, in µs. */
export const localDayStartUs = (atUs: number): number => {
  const d = new Date(Math.floor(atUs / US_PER_MS));
  d.setHours(0, 0, 0, 0);
  return d.getTime() * US_PER_MS;
};

/** Local midnight of the day before, in µs (safe across a DST change). */
export const previousDayStartUs = (atUs: number): number => localDayStartUs(localDayStartUs(atUs) - 1);

/**
 * Today's change of the current total. The baseline is yesterday's last
 * snapshot (the close before local midnight); without one, today's first.
 * Older snapshots are not "today". Null without a baseline.
 */
export function todayChange(snapshots: readonly PortfolioSnapshot[], currentTotal: number, atUs: number): DayChange | null {
  const dayStart = localDayStartUs(atUs);
  const yesterdayStart = previousDayStartUs(atUs);
  let before: PortfolioSnapshot | undefined;
  let firstToday: PortfolioSnapshot | undefined;
  for (const s of snapshots) {
    if (!Number.isFinite(s.total_usd) || s.ts_us > atUs || s.ts_us < yesterdayStart) continue;
    if (s.ts_us < dayStart) {
      if (!before || s.ts_us > before.ts_us) before = s;
    } else if (!firstToday || s.ts_us < firstToday.ts_us) firstToday = s;
  }
  const base = before ?? firstToday;
  if (!base) return null;
  const change = currentTotal - base.total_usd;
  return { change, ...(base.total_usd > 0 ? { pct: (change / base.total_usd) * 100 } : {}), since_us: base.ts_us };
}

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "2,059.62 USD"; a signed change gets an explicit sign: "-1.24 USD", "+0.00 USD". */
export function formatUsd(value: number, signed = false): string {
  const text = `${usd.format(Math.abs(value))} USD`;
  if (!signed) return value < 0 ? `-${text}` : text;
  return `${value < 0 ? '-' : '+'}${text}`;
}

export const formatPct = (pct: number): string => `${pct < 0 ? '-' : '+'}${Math.abs(pct).toFixed(2)}%`;
