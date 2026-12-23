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
    trigger_price: z.number().positive().nullable().describe('Fixed level; null for a trailing stop.'),
    trail_percent: z.number().positive().nullable(),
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
