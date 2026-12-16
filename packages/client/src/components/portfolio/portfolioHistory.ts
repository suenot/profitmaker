/**
 * Portfolio history for the balance footer (#39): the total USD value of the
 * active user's accounts, a snapshot of it once an hour while the terminal is
 * open, and today's change against the last value before local midnight.
 * Timestamps are integer microseconds (`ts_us`), measured from Date.now(), so
 * the last three digits are always zero.
 */

export const US_PER_MS = 1_000;
export const HOUR_US = 3_600 * 1_000_000;
/** One snapshot per this interval while the page is open. */
export const SNAPSHOT_INTERVAL_US = HOUR_US;
/** Snapshots older than this are pruned when a new one is written. */
export const SNAPSHOT_RETENTION_US = 90 * 24 * HOUR_US;
/** A balance read older than this is re-read before a snapshot is taken. */
export const BALANCE_MAX_AGE_MS = 5 * 60_000;

export interface PortfolioSnapshot {
  ts_us: number;
  total_usd: number;
}

export interface DayChange {
  change: number;
  /** Percent of the baseline value; undefined when the baseline was 0. */
  pct?: number;
  /** ts_us of the snapshot the change is measured from. */
  since_us: number;
}

export const nowUs = (nowMs = Date.now()): number => Math.round(nowMs) * US_PER_MS;

/** True when no snapshot was taken in the last interval. */
export const isSnapshotDue = (lastTsUs: number | undefined, atUs: number): boolean =>
  lastTsUs === undefined || atUs - lastTsUs >= SNAPSHOT_INTERVAL_US;

/** Local midnight of the day that contains atUs, in µs. */
export const localDayStartUs = (atUs: number): number => {
  const d = new Date(Math.floor(atUs / US_PER_MS));
  d.setHours(0, 0, 0, 0);
  return d.getTime() * US_PER_MS;
};

/** Local midnight of the day before the one that contains atUs, in µs (DST-safe). */
export const previousDayStartUs = (atUs: number): number => localDayStartUs(localDayStartUs(atUs) - 1);

/**
 * Today's change of the current total. The baseline is the last snapshot of
 * yesterday (the close before local midnight); without one it is the first
 * snapshot of today. Older snapshots are ignored: a close from days ago is not
 * "today". Null when there is no baseline yet.
 */
export const todayChange = (
  snapshots: ReadonlyArray<PortfolioSnapshot>,
  currentTotal: number,
  atUs: number,
): DayChange | null => {
  const dayStart = localDayStartUs(atUs);
  const yesterdayStart = previousDayStartUs(atUs);
  let before: PortfolioSnapshot | undefined;
  let firstToday: PortfolioSnapshot | undefined;
  for (const s of snapshots) {
    if (!Number.isFinite(s.total_usd) || s.ts_us > atUs || s.ts_us < yesterdayStart) continue;
    if (s.ts_us < dayStart) {
      if (!before || s.ts_us > before.ts_us) before = s;
    } else if (!firstToday || s.ts_us < firstToday.ts_us) {
      firstToday = s;
    }
  }
  const base = before ?? firstToday;
  if (!base) return null;
  const change = currentTotal - base.total_usd;
  return {
    change,
    ...(base.total_usd > 0 ? { pct: (change / base.total_usd) * 100 } : {}),
    since_us: base.ts_us,
  };
};

export interface PricedAmount {
  /** USD value; undefined when no USD market priced it. */
  value?: number;
  loading: boolean;
}

export interface PortfolioTotal {
  total: number;
  /** Some price is still loading: the total is not final. */
  loading: boolean;
  /** Assets with a balance but no USD price; they count as 0. */
  unpriced: number;
}

export const sumPortfolio = (values: Iterable<PricedAmount>): PortfolioTotal => {
  let total = 0;
  let loading = false;
  let unpriced = 0;
  for (const v of values) {
    if (v.loading) loading = true;
    else if (v.value === undefined || !Number.isFinite(v.value)) unpriced += 1;
    else total += v.value;
  }
  return { total, loading, unpriced };
};

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "2,059.62 USD"; a signed change gets an explicit + or -: "-1.24 USD". */
export const formatUsd = (value: number, signed = false): string => {
  const text = `${usd.format(Math.abs(value))} USD`;
  if (!signed) return value < 0 ? `-${text}` : text;
  return `${value < 0 ? '-' : '+'}${text}`;
};

export const formatPct = (pct: number): string => `${pct < 0 ? '-' : '+'}${Math.abs(pct).toFixed(2)}%`;
