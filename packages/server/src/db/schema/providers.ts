import { pgTable, uuid, text, integer, jsonb, timestamp } from 'drizzle-orm/pg-core';
import { users } from './users';

/**
 * Not used since 4.0.0: it kept the React client's list of data providers. The table stays
 * until its rows may be dropped, which is not reversible (see #347).
 */
export const dataProviders = pgTable('data_providers', {
  id: text('id').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: text('type').notNull(),
  status: text('status').default('connected').notNull(),
  exchanges: jsonb('exchanges').default(['*']).notNull(),
  priority: integer('priority').default(100).notNull(),
  config: jsonb('config').default({}).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});
