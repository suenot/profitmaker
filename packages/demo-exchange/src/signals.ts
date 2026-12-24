import { US_PER_DAY, US_PER_HOUR, type DemoClock } from './clock';
import { unit } from './rng';

/**
 * Invented trading signals for the demo mode: a pure function of the seed and
 * the time, like the market itself. The rules are made up and say nothing about
 * the tickers they name.
 */

export type DemoSignalState = 'inactive' | 'approaching' | 'at_level' | 'confirmed' | 'invalidated';

export interface DemoSignalEvent {
  /** Trading day, YYYY-MM-DD. */
  session: string;
  closedUs: number;
  state: 'confirmed' | 'invalidated';
  detail: string;
}

/** An invented result of a test on history. */
export interface DemoSignalTest {
  verdict: 'passed' | 'not_passed' | 'too_few_trades' | 'not_tested';
  trades: number;
  /** Mean result of a trade after costs, basis points. */
  netBp: number | null;
  /** The same for the same signals on other dates. */
  chanceBp: number | null;
}

export interface DemoSignal {
  id: string;
  title: string;
  symbol: string;
  /** Null: the rule has no bars to read, see reasons. */
  state: DemoSignalState | null;
  reasons: string[];
  session: string | null;
  closedUs: number | null;
  /** First day of the present state. */
  since: string | null;
  detail: string | null;
  /** Oldest first. */
  events: DemoSignalEvent[];
  test: DemoSignalTest;
}

interface Rule {
  id: string;
  title: string;
  symbol: string;
  details: Partial<Record<DemoSignalState, string>>;
  /** Why the rule cannot be read at all. */
  missing?: string;
  test: DemoSignalTest;
}

/** No invented rule passes: the demo must not praise a rule on a real ticker. */
const failed = (trades: number, netBp: number, chanceBp: number): DemoSignalTest => ({ verdict: 'not_passed', trades, netBp, chanceBp });
const rare = (trades: number, netBp: number, chanceBp: number): DemoSignalTest => ({ verdict: 'too_few_trades', trades, netBp, chanceBp });
const UNTESTED: DemoSignalTest = { verdict: 'not_tested', trades: 0, netBp: null, chanceBp: null };

const RULES: readonly Rule[] = [
  { id: 'DEMO-01', title: 'Close back above the 50-day average', symbol: 'SPY', details: { approaching: '{n}% below the average', at_level: 'Touching the average', confirmed: 'Side: long | {n}% above the average', invalidated: 'Fell back below the average' }, test: failed(412, 14, 17) },
  { id: 'DEMO-02', title: 'Quiet week, then a wide day', symbol: 'SPY', details: { approaching: 'Range narrows for 4 days', at_level: 'Narrowest range in 20 days', confirmed: 'Side: long | Range: {n}x normal', invalidated: 'The wide day was given back' }, test: failed(268, -6, 9) },
  { id: 'DEMO-03', title: 'Fewer stocks lift the index', symbol: 'SPY', details: { at_level: 'Breadth fell while the price rose', confirmed: 'Pullback risk', invalidated: 'Breadth caught up' }, test: UNTESTED },
  { id: 'DEMO-04', title: 'New 20-day high on rising volume', symbol: 'QQQ', details: { approaching: '{n}% below the high', at_level: 'At the 20-day high', confirmed: 'Side: long | Volume: {n}x normal', invalidated: 'Closed back in the range' }, test: failed(530, 21, 19) },
  { id: 'DEMO-05', title: 'Gap filled within three days', symbol: 'AAPL', details: { approaching: '{n}% to the edge of the gap', at_level: 'Inside the gap', confirmed: 'Side: long | Gap: {n}%', invalidated: 'Closed through the gap' }, test: failed(147, 3, 11) },
  { id: 'DEMO-06', title: 'Third test of a falling line', symbol: 'AAPL', details: { approaching: 'Two tests so far', at_level: 'Third test today', confirmed: 'Side: short\nTests: 3\nDistance: {n}%', invalidated: 'Closed above the line' }, test: rare(12, 40, 8) },
  { id: 'DEMO-07', title: 'First red day after five green ones', symbol: 'TQQQ', details: { approaching: 'Five green days', confirmed: 'Side: short | Fell {n}%', invalidated: 'Made a new high' }, test: failed(196, -18, -12) },
  { id: 'DEMO-08', title: 'Strong month in an average year', symbol: 'SPX', details: { confirmed: 'Mean of the month +{n}%', invalidated: 'Fell through the start of the month' }, test: rare(9, 95, 60) },
  { id: 'DEMO-09', title: 'Pullback to the 20-day average', symbol: 'NVDA', details: {}, missing: 'no daily bars for NVDA on the demo market', test: UNTESTED },
];

/** The invented exchange closes its day at 21:00 UTC all year round and rests at weekends only. */
const CLOSE_US = 21 * US_PER_HOUR;
/** Days a setup and its end fit in. */
const BLOCK = 15;
/** How far back a present state is followed. */
const SINCE_MAX = 300;

/** Weekdays since Monday, December 29, 1969. */
function sessionAt(dayNumber: number): { session: number; weekend: boolean } {
  const fromMonday = dayNumber + 3;
  const weekday = fromMonday % 7;
  return { session: Math.floor(fromMonday / 7) * 5 + Math.min(weekday, 4), weekend: weekday > 4 };
}
const dayOf = (session: number): number => Math.floor(session / 5) * 7 + (session % 5) - 3;
const dateOf = (session: number): string => new Date((dayOf(session) * US_PER_DAY) / 1000).toISOString().slice(0, 10);
const closeOf = (session: number): number => dayOf(session) * US_PER_DAY + CLOSE_US;

/** The last day that has closed. */
function lastSession(nowUs: number): number {
  const day = Math.floor(nowUs / US_PER_DAY);
  const { session, weekend } = sessionAt(day);
  return weekend || nowUs >= day * US_PER_DAY + CLOSE_US ? session : session - 1;
}

/** A setup forms, waits for its confirmation, gives a signal or breaks, and is over before the next one starts. */
function stateOf(seed: number, rule: number, session: number): { state: DemoSignalState; block: number } {
  const shifted = session + rule * 4;
  const block = Math.floor(shifted / BLOCK);
  const u = (part: number) => unit(seed, block, rule, part, 0x7369676e);
  let day = (shifted % BLOCK) - Math.floor(u(1) * 3);
  if (u(0) < 0.2 || day < 0) return { state: 'inactive', block };
  const has = RULES[rule]!.details;
  const stages: readonly [DemoSignalState, number][] = [
    ['approaching', has.approaching ? 1 + Math.floor(u(2) * 2) : 0],
    ['at_level', has.at_level ? 1 + Math.floor(u(3) * 2) : 0],
    u(4) < 0.65 ? ['confirmed', 3 + Math.floor(u(5) * 4)] : ['invalidated', 1 + Math.floor(u(5) * 3)],
  ];
  for (const [state, days] of stages) {
    if (day < days) return { state, block };
    day -= days;
  }
  return { state: 'inactive', block };
}

function read(seed: number, index: number, last: number, days: number, nowUs: number): DemoSignal {
  const rule = RULES[index]!;
  const head = { id: rule.id, title: rule.title, symbol: rule.symbol, test: rule.test };
  if (rule.missing) return { ...head, state: null, reasons: [rule.missing], session: null, closedUs: null, since: null, detail: null, events: [] };
  const at = (session: number) => stateOf(seed, index, session);
  const detail = (session: number): string | null => {
    const { state, block } = at(session);
    return rule.details[state]?.replace('{n}', (1.2 + unit(seed, block, index, 9, 0x7369676e) * 2.6).toFixed(1)) ?? null;
  };
  const { state } = at(last);
  let start = last;
  while (last - start < SINCE_MAX && at(start - 1).state === state) start--;
  const events: DemoSignalEvent[] = [];
  const from = nowUs - days * US_PER_DAY;
  for (let s = last; closeOf(s) >= from; s--) {
    const now = at(s).state;
    if ((now === 'confirmed' || now === 'invalidated') && at(s - 1).state !== now) events.push({ session: dateOf(s), closedUs: closeOf(s), state: now, detail: detail(s)! });
  }
  return { ...head, state, reasons: [], session: dateOf(last), closedUs: closeOf(last), since: dateOf(start), detail: detail(last), events: events.reverse() };
}

/** Every invented rule, or those on one ticker, with the events of the last `days` calendar days. */
export function demoSignals(seed: number, clock: DemoClock, q: { symbol?: string | undefined; days: number }): DemoSignal[] {
  const now = clock.nowUs();
  const last = lastSession(now);
  const symbol = q.symbol?.toUpperCase();
  return RULES.flatMap((r, i) => (symbol && r.symbol !== symbol ? [] : [read(seed, i, last, q.days, now)]));
}
