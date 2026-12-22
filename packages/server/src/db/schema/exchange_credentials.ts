import { bigint, boolean, index, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

/** Exchange accounts kept on this server; `sealed` holds their keys (keys/dbSource.ts), `key_id` says which master key sealed them. */
export const exchangeCredentials = pgTable(
  'exchange_credentials',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    exchange: text('exchange').notNull(),
    label: text('label'),
    readOnly: boolean('read_only').notNull(),
    sealed: text('sealed').notNull(),
    keyId: text('key_id').notNull(),
    createdAtUs: bigint('created_at_us', { mode: 'number' }).notNull(),
    updatedAtUs: bigint('updated_at_us', { mode: 'number' }).notNull(),
  },
  (t) => [index('exchange_credentials_user_id_idx').on(t.userId)],
);
