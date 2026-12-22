import type { Signal, SignalList, SignalState } from '@profitmaker/types/contract';
import { formatDay, usFromMs } from '../../lib/time';
import { bool, readConfig, type Schema } from '../config';

/** Pure parts of the Signals widget and of the signal marks on the chart. */

/** US tickers that exchanges list as contracts or tokens, by the names they go under. */
const NAMES: Readonly<Record<string, readonly string[]>> = {
  SPY: ['SPYX', 'SPYON', 'SPYB'],
  QQQ: ['QQQX', 'QQQON', 'QQQB'],
  TQQQ: ['TQQQX', 'TQQQON', 'TQQQB'],
  AAPL: ['AAPLX', 'AAPLON', 'AAPLB'],
  NVDA: ['NVDAX', 'NVDAON', 'NVDAB'],
  SMH: ['SMHON', 'SMHB'],
  GME: ['GMEON', 'GMEB'],
  // Never the bare name: SPX is a memecoin on every crypto exchange.
  SPX: ['US500', 'SPX500'],
};
const TICKER = new Map(Object.entries(NAMES).flatMap(([ticker, names]) => names.map((name) => [name, ticker] as const)));

/**
 * The US ticker a pair follows, null when none. A bare name counts for a
 * derivative only: on the spot market SPY or GME is somebody's token.
 */
export function tickerOf(symbol: string): string | null {
  const base = (symbol.split('/')[0] ?? '').toUpperCase();
  const known = TICKER.get(base);
  if (known) return known;
  return symbol.includes(':') && base !== 'SPX' && base in NAMES ? base : null;
}

export interface SignalsConfig {
  /** Signals of every ticker, also when the pair has its own. */
  all: boolean;
}
export const SIGNALS_DEFAULTS: SignalsConfig = { all: false };
const SCHEMA: Schema<SignalsConfig> = { all: bool };
export function readSignalsConfig(raw: Readonly<Record<string, unknown>> | null | undefined): SignalsConfig {
  return readConfig(raw, SIGNALS_DEFAULTS, SCHEMA);
}

/** Where a rule stands, in the words of the terminal. */
export const STATE_NAMES: Readonly<Record<SignalState, string>> = {
  confirmed: 'Confirmed',
  at_level: 'Waiting for confirmation',
  approaching: 'Getting close',
  invalidated: 'Cancelled',
  inactive: 'No signal',
};
/** Most pressing first. The rest say nothing now. */
const ACTIVE: readonly SignalState[] = ['confirmed', 'at_level', 'approaching', 'invalidated'];

export interface SignalGroup {
  /** Null: rules that could not be read. */
  state: SignalState | null;
  name: string;
  signals: Signal[];
}

/** Rules by where they stand: those with something to say, and the rest. The latest change comes first. */
export function groupSignals(signals: readonly Signal[]): { active: SignalGroup[]; quiet: SignalGroup[] } {
  const latest = (a: Signal, b: Signal) => (b.since ?? '').localeCompare(a.since ?? '') || a.symbol.localeCompare(b.symbol) || a.title.localeCompare(b.title);
  const group = (state: SignalState | null, name: string): SignalGroup => ({ state, name, signals: signals.filter((s) => s.state === state).sort(latest) });
  const some = (g: SignalGroup) => g.signals.length > 0;
  return {
    active: ACTIVE.map((s) => group(s, STATE_NAMES[s])).filter(some),
    quiet: [group('inactive', STATE_NAMES.inactive), group(null, 'No data')].filter(some),
  };
}

/** The last closed day any of the rules has read. */
export const lastSession = (list: SignalList): string | null =>
  list.signals.reduce<string | null>((max, s) => (s.session !== null && (max === null || s.session > max) ? s.session : max), null);

/** A trading day, the same date in every time zone: Dec 17, or Dec 17, 2025 beside a day of another year. */
export function formatSession(session: string, beside?: string | null): string {
  const day = formatDay(usFromMs(Date.parse(`${session}T12:00:00Z`)), 'utc');
  return beside?.slice(0, 4) === session.slice(0, 4) ? day.replace(/, \d{4}$/, '') : day;
}

/** A confirmation or a cancellation as a mark on the chart. */
export interface SignalMark {
  id: string;
  ts_us: number;
  session: string;
  state: 'confirmed' | 'invalidated';
  title: string;
  detail: string | null;
}

/** Every event of the rules, newest first. */
export function signalMarks(signals: readonly Signal[]): SignalMark[] {
  return signals
    .flatMap((s) => s.events.map((e) => ({ id: `${s.id} ${e.session} ${e.state}`, ts_us: e.ts_us, session: e.session, state: e.state, title: s.title, detail: e.detail })))
    .sort((a, b) => b.ts_us - a.ts_us || a.id.localeCompare(b.id));
}
