import { z } from 'zod';
import { exchangeIdSchema, marketSchema, sideSchema, symbolSchema } from './common';

/**
 * Conditional orders the server keeps and fires itself (contract 1.8.0):
 * take profit, stop loss, trailing stop and trigger entries that the exchange
 * never sees until they fire. They work for every exchange, also where it has
 * no such order type, and fire while no page is open. Prices are compared
 * with the last price of the server's ticker for the symbol. Where the server
 * gets an account's keys only on its owner's sign-in, they fire only while
 * that sign-in lasts (sign_in_until_ts_us, contract 1.15.0), or for as long as
 * the owner let the order work without it (without_sign_in_us, contract 1.24.0).
 * The distance of a take profit, a stop loss and a trailing stop can change
 * with time (steps, contract 1.25.0): wide at first, tighter later.
 */

export const CONDITIONAL_KINDS = ['take_profit', 'stop_loss', 'trailing_stop', 'trigger'] as const;
export const conditionalKindSchema = z
  .enum(CONDITIONAL_KINDS)
  .meta({
    id: 'ConditionalKind',
    description:
      'take_profit and stop_loss close a position at a price; trailing_stop follows the best price and fires when the price turns back by the trail; trigger opens an order when the price crosses a level.',
  });
export type ConditionalKind = z.infer<typeof conditionalKindSchema>;

export const CONDITIONAL_STATUSES = ['active', 'triggered', 'placed', 'failed', 'canceled'] as const;
export const conditionalStatusSchema = z
  .enum(CONDITIONAL_STATUSES)
  .meta({
    id: 'ConditionalStatus',
    description: 'active: watching the price; triggered: the price crossed and the order is being placed; placed: the exchange took it; failed: the exchange refused it (see message); canceled: by the owner, or by a sibling of its oco_group that fired.',
  });
export type ConditionalStatus = z.infer<typeof conditionalStatusSchema>;

/** At most this many steps in one order, and the latest a step can start: 30 days after the order. */
export const MAX_DISTANCE_STEPS = 10;
export const MAX_STEP_AFTER_US = 30 * 86_400_000_000;

export const distanceStepSchema = z
  .object({
    after_us: z.number().int().min(0).max(MAX_STEP_AFTER_US).describe('How long after the order was created this distance comes into force, in microseconds; 0 in the first step.'),
    percent: z.number().positive().max(999).describe('The distance in percent: from entry_price for a take profit and a stop loss, from the best price for a trailing stop.'),
  })
  .meta({ id: 'DistanceStep', description: 'One distance of an order whose distance changes with time. It is in force until the next step starts; the last one until the order ends. Since contract 1.25.0.' });
export type DistanceStep = z.infer<typeof distanceStepSchema>;

/** The index of the step in force this long after the order was created. */
export function stepAt(steps: readonly DistanceStep[], elapsedUs: number): number {
  let i = 0;
  while (i + 1 < steps.length && steps[i + 1]!.after_us <= elapsedUs) i++;
  return i;
}

type Closing = 'take_profit' | 'stop_loss';

/** Where the level of a closing order lies: a sell closes a long, so its take profit is above the entry and its stop loss below; a buy the other way round. */
export const closesWhen = (kind: Closing, side: 'buy' | 'sell'): 'above' | 'below' => ((kind === 'take_profit') === (side === 'sell') ? 'above' : 'below');

/** The price of a take profit or a stop loss at this distance from the entry. */
export function levelAtDistance(kind: Closing, side: 'buy' | 'sell', entry: number, percent: number): number {
  const signed = closesWhen(kind, side) === 'above' ? percent : -percent;
  return Number((entry * (1 + signed / 100)).toPrecision(12));
}

/** What is wrong with the steps of an order to be created; null when they can be kept. */
export function stepsProblem(o: {
  kind: ConditionalKind;
  side: 'buy' | 'sell';
  order_type?: string | undefined;
  entry_price?: number | undefined;
  when?: string | undefined;
  trigger_price?: number | undefined;
  trail_percent?: number | undefined;
  trail_amount?: number | undefined;
  steps: readonly DistanceStep[];
}): string | null {
  if (o.kind === 'trigger') return 'a trigger has no entry to count steps from';
  if ([o.when, o.trigger_price, o.trail_percent, o.trail_amount].some((x) => x !== undefined)) return 'steps take the place of when, trigger_price, trail_percent and trail_amount';
  if (o.order_type === 'limit') return 'an order with steps goes out at market';
  if (o.steps[0]?.after_us !== 0) return 'the first step starts at after_us 0';
  if (o.steps.some((s, i) => i > 0 && s.after_us <= o.steps[i - 1]!.after_us)) return 'each step starts later than the one before it';
  if (o.kind === 'trailing_stop') return o.steps.some((s) => s.percent > 50) ? 'a trail is at most 50%' : null;
  const { kind, side, entry_price: entry } = o;
  if (entry === undefined) return 'a take profit and a stop loss with steps need entry_price';
  return o.steps.some((s) => levelAtDistance(kind, side, entry, s.percent) <= 0) ? 'a distance below the entry must be under 100%' : null;
}

export const conditionalOrderSchema = z
  .object({
    id: z.string(),
    account_id: z.string(),
    exchange: exchangeIdSchema,
    market: marketSchema,
    symbol: symbolSchema,
    side: sideSchema.describe('The side of the order placed when it fires.'),
    amount: z.number().positive(),
    kind: conditionalKindSchema,
    when: z.enum(['above', 'below']).describe('Fires when the last price is at or above, or at or below, the trigger price (for a trailing stop: the trailing level).'),
    trigger_price: z.number().positive().nullable().describe('Fixed level; null for a trailing stop. With steps: the level now, changed when a step starts.'),
    trail_percent: z.number().positive().nullable().describe('Trailing stop: the distance behind the best price in percent. With steps: the distance now, changed when a step starts.'),
    trail_amount: z.number().positive().nullable(),
    peak_price: z.number().positive().nullable().describe('Trailing stop: the best price seen since it started.'),
    order_type: z.enum(['market', 'limit']),
    limit_price: z.number().positive().nullable(),
    reduce_only: z.boolean(),
    oco_group: z.string().nullable().describe('Orders of one group cancel each other: the first to fire cancels the rest (take profit plus stop loss).'),
    status: conditionalStatusSchema,
    order_id: z.string().nullable().describe('The exchange order once placed.'),
    message: z.string().nullable(),
    created_ts_us: z.number().int(),
    updated_ts_us: z.number().int(),
    fired_ts_us: z.number().int().nullable(),
    sign_in_until_ts_us: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe("While active, where the server gets the account's keys only on its owner's sign-in: until when it can place the order, on the sign-in or on the order's own permission, whichever ends later. Signing in to the terminal again moves it on. A time in the past (0: the server holds no sign-in): it fails if the price is reached before that. null: no such limit."),
    without_sign_in_until_ts_us: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe("While active: until when the order works also with its owner signed out, as asked for with without_sign_in_us (the key service may have cut it). null: it needs the sign-in, or needs none at all. Since contract 1.24.0."),
    steps: z.array(distanceStepSchema).nullable().optional().describe('How the distance changes with time, counted from created_ts_us; null: it does not. Since contract 1.25.0.'),
    entry_price: z.number().positive().nullable().optional().describe('With the steps of a take profit or a stop loss: the price their distances are counted from. Since contract 1.25.0.'),
    leverage: z.number().int().positive().nullable().optional().describe('The leverage the order carries when it is placed; null: none was given. Since contract 1.29.0.'),
  })
  .meta({ id: 'ConditionalOrder' });
export type ConditionalOrder = z.infer<typeof conditionalOrderSchema>;

export const conditionalOrdersSchema = z.object({ orders: z.array(conditionalOrderSchema) }).meta({ id: 'ConditionalOrders' });
export type ConditionalOrders = z.infer<typeof conditionalOrdersSchema>;

/** The bounds of without_sign_in_us: a minute, and 365 days. The server's own maximum is in limits of GET /api/runtime. */
export const MIN_WITHOUT_SIGN_IN_US = 60_000_000;
export const MAX_WITHOUT_SIGN_IN_US = 365 * 86_400_000_000;

/** At most this many active conditional orders per user. */
export const MAX_ACTIVE_CONDITIONAL = 50;
