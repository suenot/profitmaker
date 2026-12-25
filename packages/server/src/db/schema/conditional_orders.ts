import type { DistanceStep } from '@profitmaker/types/contract';
import { bigint, boolean, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

/**
 * Conditional orders the server keeps and fires itself (services/conditional).
 * sso_user_id is the identity whose trade keys place the order when it fires;
 * it is the SSO session that created it, which had trade access then.
 * grant_id is the key service's leave to place it while they are signed out, up
 * to grant_until_us (services/standingGrants.ts); it goes once that is revoked.
 * steps change the distance with time, counted from created_at: trigger_price
 * (from entry_price) or trail_percent then hold what is in force.
 * leverage goes with the order on the exchanges whose orders carry their own.
 */
export const conditionalOrders = pgTable(
  'conditional_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ssoUserId: text('sso_user_id').notNull(),
    accountId: text('account_id').notNull(),
    exchange: text('exchange').notNull(),
    market: text('market').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    amount: doublePrecision('amount').notNull(),
    kind: text('kind').notNull(),
    when: text('when').notNull(),
    triggerPrice: doublePrecision('trigger_price'),
    trailPercent: doublePrecision('trail_percent'),
    trailAmount: doublePrecision('trail_amount'),
    peakPrice: doublePrecision('peak_price'),
    orderType: text('order_type').notNull(),
    limitPrice: doublePrecision('limit_price'),
    reduceOnly: boolean('reduce_only').notNull().default(false),
    ocoGroup: text('oco_group'),
    status: text('status').notNull().default('active'),
    orderId: text('order_id'),
    message: text('message'),
    grantId: text('grant_id'),
    grantUntilUs: bigint('grant_until_us', { mode: 'number' }),
    steps: jsonb('steps').$type<DistanceStep[]>(),
    entryPrice: doublePrecision('entry_price'),
    leverage: integer('leverage'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    firedAt: timestamp('fired_at', { withTimezone: true }),
  },
  (t) => [index('conditional_orders_status_idx').on(t.status), index('conditional_orders_user_id_idx').on(t.userId)],
);
