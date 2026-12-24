import type { Signal, SignalList, SignalState, SignalTest, SignalVerdict } from '@profitmaker/types/contract';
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
/** What a test on market history says about a rule. Not "failed": a small edge can hide from the test. */
export const VERDICT_NAMES: Readonly<Record<SignalVerdict, string>> = {
  passed: 'Beat chance in a test',
  not_passed: 'No better than chance in a test',
  too_few_trades: 'Too few trades to judge',
  not_tested: 'Not tested on history',
};
const percent = (bp: number) => `${bp > 0 ? '+' : ''}${(bp / 100).toFixed(2)}%`;
const tradesOf = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'trade' : 'trades'}`;

/** The numbers behind a verdict, null when there are none. A rule with too few trades gets their count only: a mean of a few says nothing. */
export function testNumbers(test: SignalTest | undefined): string | null {
  if (!test || test.verdict === 'not_tested') return null;
  const parts = [`Test on history: ${tradesOf(test.trades)}.`];
  if (test.verdict !== 'too_few_trades') {
    if (test.net_bp !== null) parts.push(`After costs a trade made ${percent(test.net_bp)} on average.`);
    if (test.chance_bp !== null) parts.push(`The same signals on other dates made ${percent(test.chance_bp)}.`);
  }
  return parts.join(' ');
}

/** What is known about the rules shown, in one line; null when only the rows can say it. */
export function testSummary(list: SignalList): string | null {
  const having = (v: SignalVerdict) => list.signals.filter((s) => s.test?.verdict === v).length;
  const passed = having('passed');
  const judged = passed + having('not_passed');
  if (passed > 0) return `${passed} of ${judged} tested rules beat chance on market history.`;
  if (judged > 0) return 'No rule here beat chance in a test on market history.';
  if (list.signals.length === 0) return null;
  if (having('not_tested') === list.signals.length) return 'These rules were never tested on real market history.';
  // Silence of the source is not a test that was skipped.
  return list.signals.every((s) => !s.test) ? 'Nothing is known about how these rules did on market history.' : null;
}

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
  verdict: SignalVerdict | null;
}

/** Every event of the rules, newest first. */
export function signalMarks(signals: readonly Signal[]): SignalMark[] {
  return signals
    .flatMap((s) => s.events.map((e) => ({ id: `${s.id} ${e.session} ${e.state}`, ts_us: e.ts_us, session: e.session, state: e.state, title: s.title, detail: e.detail, verdict: s.test?.verdict ?? null })))
    .sort((a, b) => b.ts_us - a.ts_us || a.id.localeCompare(b.id));
}
