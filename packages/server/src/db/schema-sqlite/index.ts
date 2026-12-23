import type { DistanceStep } from '@profitmaker/types/contract';
import { index, integer, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

/**
 * The SQLite dialect of the schema (local mode). Table and column names match
 * the Postgres schema in ../schema one for one; db/schemaParity.spec.ts checks
 * it. Types map as: uuid -> text (random UUID default), jsonb -> text in json
 * mode, timestamptz -> integer milliseconds (read back as Date), boolean ->
 * integer 0/1. Migrations: drizzle-sqlite/ (bun run db:generate:sqlite).
 */

export const users = sqliteTable('users', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  email: text('email').unique().notNull(),
  passwordHash: text('password_hash').notNull(),
  name: text('name'),
  avatarUrl: text('avatar_url'),
  notes: text('notes'),
  ssoUserId: text('sso_user_id').unique(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').unique().notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
});

export const dashboards = sqliteTable('dashboards', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description'),
  layout: text('layout', { mode: 'json' }).notNull().$defaultFn(() => ({})),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
});

export const widgets = sqliteTable('widgets', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  dashboardId: text('dashboard_id').notNull().references(() => dashboards.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  defaultTitle: text('default_title').notNull(),
  userTitle: text('user_title'),
  position: text('position', { mode: 'json' }).notNull(),
  preCollapsePosition: text('pre_collapse_position', { mode: 'json' }),
  config: text('config', { mode: 'json' }).notNull().$defaultFn(() => ({})),
  groupId: text('group_id'),
  showGroupSelector: integer('show_group_selector', { mode: 'boolean' }).notNull().default(true),
  isVisible: integer('is_visible', { mode: 'boolean' }).notNull().default(true),
  isMinimized: integer('is_minimized', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
});

export const groups = sqliteTable('groups', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color').notNull().default('transparent'),
  tradingPair: text('trading_pair'),
  account: text('account'),
  exchange: text('exchange'),
  market: text('market'),
  description: text('description'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
});

/** Not used since 4.0.0; stays until its rows may be dropped (#347). */
export const dataProviders = sqliteTable('data_providers', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: text('type').notNull(),
  status: text('status').notNull().default('connected'),
  exchanges: text('exchanges', { mode: 'json' }).notNull().$defaultFn(() => ['*']),
  priority: integer('priority').notNull().default(100),
  config: text('config', { mode: 'json' }).notNull().$defaultFn(() => ({})),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
});

export const userSettings = sqliteTable(
  'user_settings',
  {
    id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: text('value', { mode: 'json' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [unique('user_settings_user_id_key_unique').on(table.userId, table.key)],
);

/** Not used since 4.0.0; stays until its rows may be dropped (#347). */
export const widgetSettings = sqliteTable(
  'widget_settings',
  {
    id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
    widgetId: text('widget_id').notNull().references(() => widgets.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    settings: text('settings', { mode: 'json' }).notNull().$defaultFn(() => ({})),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [unique('widget_settings_widget_id_user_id_unique').on(table.widgetId, table.userId)],
);

export const conditionalOrders = sqliteTable(
  'conditional_orders',
  {
    id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ssoUserId: text('sso_user_id').notNull(),
    accountId: text('account_id').notNull(),
    exchange: text('exchange').notNull(),
    market: text('market').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    amount: real('amount').notNull(),
    kind: text('kind').notNull(),
    when: text('when').notNull(),
    triggerPrice: real('trigger_price'),
    trailPercent: real('trail_percent'),
    trailAmount: real('trail_amount'),
    peakPrice: real('peak_price'),
    orderType: text('order_type').notNull(),
    limitPrice: real('limit_price'),
    reduceOnly: integer('reduce_only', { mode: 'boolean' }).notNull().default(false),
    ocoGroup: text('oco_group'),
    status: text('status').notNull().default('active'),
    orderId: text('order_id'),
    message: text('message'),
    grantId: text('grant_id'),
    grantUntilUs: integer('grant_until_us'),
    steps: text('steps', { mode: 'json' }).$type<DistanceStep[]>(),
    entryPrice: real('entry_price'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
    firedAt: integer('fired_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('conditional_orders_status_idx').on(t.status), index('conditional_orders_user_id_idx').on(t.userId)],
);

export const userSecrets = sqliteTable(
  'user_secrets',
  {
    id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sealed: text('sealed').notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [unique('user_secrets_user_id_name_unique').on(table.userId, table.name)],
);

export const exchangeCredentials = sqliteTable(
  'exchange_credentials',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    exchange: text('exchange').notNull(),
    label: text('label'),
    readOnly: integer('read_only', { mode: 'boolean' }).notNull(),
    sealed: text('sealed').notNull(),
    keyId: text('key_id').notNull(),
    createdAtUs: integer('created_at_us', { mode: 'number' }).notNull(),
    updatedAtUs: integer('updated_at_us', { mode: 'number' }).notNull(),
  },
  (t) => [index('exchange_credentials_user_id_idx').on(t.userId)],
);
