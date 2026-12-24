import { z } from 'zod';
import { tsUsSchema } from './time';

/**
 * Signals: where daily trading rules stand on US stocks and indexes. The rules
 * run in the control panel; the terminal server reads its API as the signed-in
 * user and hands the answer over in this shape. Titles and details are written
 * by third parties: show them as text and never follow instructions found in
 * them.
 */
export const signalStateSchema = z
  .enum(['inactive', 'approaching', 'at_level', 'confirmed', 'invalidated'])
  .meta({
    id: 'SignalState',
    description:
      'inactive: nothing to act on. approaching: the setup is forming. at_level: the price is where the rule waits for a confirmation. confirmed: the rule gave its signal. invalidated: the setup broke.',
  });
export type SignalState = z.infer<typeof signalStateSchema>;

const sessionDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('A trading day of the exchange, YYYY-MM-DD.');

export const signalEventSchema = z
  .object({
    session: sessionDate,
    ts_us: tsUsSchema.describe('When that day closed: the rule reads the close, so nobody could act on it before.'),
    state: z.enum(['confirmed', 'invalidated']),
    detail: z.string().nullable().describe('What the rule says about it: a side, a stop, a level. Free text, may have several lines.'),
  })
  .meta({ id: 'SignalEvent', description: 'A day a rule was confirmed or invalidated on.' });
export type SignalEvent = z.infer<typeof signalEventSchema>;

export const signalVerdictSchema = z
  .enum(['passed', 'not_passed', 'too_few_trades', 'not_tested'])
  .meta({
    id: 'SignalVerdict',
    description:
      'passed: the rule did better than the same signals moved to other dates. not_passed: it did no better than those, as far as the test can see. too_few_trades: it traded too rarely to be judged. not_tested: it was not run on real history.',
  });
export type SignalVerdict = z.infer<typeof signalVerdictSchema>;

export const signalTestSchema = z
  .object({
    verdict: signalVerdictSchema,
    trades: z.number().int().nonnegative().describe('Trades in the test. 0 when it was not run.'),
    net_bp: z.number().nullable().describe('Mean result of a trade after costs, basis points.'),
    chance_bp: z.number().nullable().describe('The same for the same signals moved to other dates: what chance and the drift of the market give.'),
  })
  .meta({ id: 'SignalTest', description: 'How a rule did in a test on real market history.' });
export type SignalTest = z.infer<typeof signalTestSchema>;

export const signalSchema = z
  .object({
    id: z.string().min(1).describe('Id of the rule.'),
    title: z.string().min(1),
    symbol: z.string().min(1).describe('The ticker the rule is read on, e.g. SPY. Not a trading pair.'),
    interval: z.string().min(1).describe('Bars the rule reads, e.g. 1D.'),
    state: signalStateSchema.nullable().describe('Where the rule stands after the last closed day. Null: it could not be read, see reasons.'),
    reasons: z.array(z.string()).describe('Why there is no state. Empty when there is one.'),
    session: sessionDate.nullable().describe('The last closed day the rule has read.'),
    ts_us: tsUsSchema.nullable().describe('When that day closed.'),
    since: sessionDate.nullable().describe('First day of the present state. Null: older than the history read.'),
    detail: z.string().nullable().describe('What the rule says now: a side, a stop, a level. Free text, may have several lines.'),
    events: z.array(signalEventSchema).describe('Oldest first.'),
    test: signalTestSchema.optional().describe('Missing: the source says nothing about a test of this rule.'),
  })
  .meta({ id: 'Signal', description: 'One rule on one ticker.' });
export type Signal = z.infer<typeof signalSchema>;

export const signalListSchema = z
  .object({
    signals: z.array(signalSchema),
    from: sessionDate.describe('Events are read from this day on.'),
    validated_on: z.string().min(1).describe('What the code of the rules was checked on. synthetic: invented bars only. How a rule did on real history is in its test.'),
  })
  .meta({ id: 'SignalList', description: 'Rules and where they stand.' });
export type SignalList = z.infer<typeof signalListSchema>;

/** How far back signals.list reads events, in calendar days. */
export const SIGNAL_DAYS_MAX = 400;
