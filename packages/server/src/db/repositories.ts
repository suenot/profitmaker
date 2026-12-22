import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import type * as pg from './schema';

/**
 * What routes and services need from storage, with no SQL and no dialect.
 * Two implementations share one drizzle body (./drizzleRepos): Postgres for
 * the hosted and self-hosted servers, SQLite for the local install.
 */

export type UserRow = InferSelectModel<typeof pg.users>;
export type DashboardRow = InferSelectModel<typeof pg.dashboards>;
export type WidgetRow = InferSelectModel<typeof pg.widgets>;
export type GroupRow = InferSelectModel<typeof pg.groups>;
export type ProviderRow = InferSelectModel<typeof pg.dataProviders>;
export type UserSettingRow = InferSelectModel<typeof pg.userSettings>;
export type WidgetSettingRow = InferSelectModel<typeof pg.widgetSettings>;
export type ConditionalRow = InferSelectModel<typeof pg.conditionalOrders>;
export type CredentialRow = InferSelectModel<typeof pg.exchangeCredentials>;
export type CredentialPatch = Partial<Pick<CredentialRow, 'label' | 'readOnly' | 'sealed' | 'keyId' | 'updatedAtUs'>>;
export type NewConditional = Omit<InferInsertModel<typeof pg.conditionalOrders>, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'firedAt' | 'orderId' | 'message'>;
export type ConditionalPatch = Partial<Pick<ConditionalRow, 'status' | 'peakPrice' | 'orderId' | 'message' | 'firedAt'>>;

export type NewUser = Pick<InferInsertModel<typeof pg.users>, 'email' | 'passwordHash' | 'name' | 'ssoUserId'>;
export type NewDashboard = Omit<InferInsertModel<typeof pg.dashboards>, 'id' | 'createdAt' | 'updatedAt'>;
export type NewWidget = Omit<InferInsertModel<typeof pg.widgets>, 'id' | 'createdAt' | 'updatedAt'>;
export type NewGroup = Omit<InferInsertModel<typeof pg.groups>, 'id' | 'createdAt' | 'updatedAt'>;
export type NewProvider = Omit<InferInsertModel<typeof pg.dataProviders>, 'createdAt' | 'updatedAt'>;

export type DashboardPatch = Partial<Pick<DashboardRow, 'title' | 'description' | 'layout' | 'isDefault'>>;
export type WidgetPatch = Partial<
  Pick<WidgetRow, 'userTitle' | 'position' | 'preCollapsePosition' | 'config' | 'groupId' | 'showGroupSelector' | 'isVisible' | 'isMinimized'>
>;
export type GroupPatch = Partial<Pick<GroupRow, 'name' | 'color' | 'tradingPair' | 'account' | 'exchange' | 'market' | 'description'>>;
export type ProviderPatch = Partial<Pick<ProviderRow, 'name' | 'type' | 'status' | 'exchanges' | 'priority' | 'config'>>;

export interface UserIdentity {
  id: string;
  email: string;
  name: string | null;
}

/** The default workspace of a new user, as data (services/defaultDashboard). */
export interface WorkspaceSeed {
  group: Omit<NewGroup, 'userId'>;
  provider: Omit<NewProvider, 'userId'>;
  dashboard: Omit<NewDashboard, 'userId'>;
  widgets: Array<Omit<NewWidget, 'dashboardId' | 'groupId'>>;
  /** Settings to store; dashboard_id and group_id placeholders are filled in. */
  settings: (ids: { dashboardId: string; groupId: string }) => Array<[string, unknown]>;
}

/** A unique index refused the write (email taken, for example). */
export class UniqueViolation extends Error {
  constructor(message = 'unique constraint violated') {
    super(message);
    this.name = 'UniqueViolation';
  }
}

export interface Repositories {
  readonly dialect: 'postgres' | 'sqlite';
  /** True when the database answers. */
  ping(): Promise<boolean>;

  users: {
    findByEmail(email: string): Promise<(UserIdentity & { passwordHash: string; ssoUserId: string | null }) | null>;
    findBySsoUserId(ssoUserId: string): Promise<UserIdentity | null>;
    /** Bind a user with no SSO identity yet; null when someone bound it first. */
    bindSso(userId: string, ssoUserId: string): Promise<UserIdentity | null>;
    /** Null when the email or SSO id is already taken. */
    createIfAbsent(values: NewUser): Promise<UserIdentity | null>;
  };

  sessions: {
    create(userId: string, token: string, expiresAt: Date): Promise<void>;
    /** The first session whose stored token is one of `tokens`, with its user. */
    find(tokens: string[]): Promise<(UserIdentity & { expiresAt: Date }) | null>;
    deleteByTokens(tokens: string[]): Promise<void>;
    deleteExpired(now: Date): Promise<void>;
  };

  /**
   * A new user with its first session and default workspace, all or nothing.
   * Throws UniqueViolation when the email is taken.
   */
  register(
    user: NewUser,
    session: { token: string; expiresAt: Date },
    workspace: (userId: string) => WorkspaceSeed,
  ): Promise<UserIdentity>;

  dashboards: {
    list(userId: string): Promise<DashboardRow[]>;
    get(userId: string, id: string): Promise<DashboardRow | null>;
    create(values: NewDashboard): Promise<DashboardRow>;
    update(userId: string, id: string, patch: DashboardPatch): Promise<DashboardRow | null>;
    delete(userId: string, id: string): Promise<DashboardRow | null>;
    owns(userId: string, id: string): Promise<boolean>;
  };

  widgets: {
    list(dashboardId: string): Promise<WidgetRow[]>;
    get(id: string): Promise<WidgetRow | null>;
    create(values: NewWidget): Promise<WidgetRow>;
    update(id: string, patch: WidgetPatch): Promise<WidgetRow | null>;
    delete(id: string): Promise<void>;
    /** Whether the widget sits on one of the user's dashboards. */
    owns(userId: string, widgetId: string): Promise<boolean>;
    /** Of these ids, the widgets on the user's dashboards. */
    ownedIds(userId: string, ids: string[]): Promise<string[]>;
    /** Write many positions at once (id -> position); the updated rows. */
    setPositions(positions: Record<string, unknown>): Promise<WidgetRow[]>;
  };

  groups: {
    list(userId: string): Promise<GroupRow[]>;
    get(userId: string, id: string): Promise<GroupRow | null>;
    create(values: NewGroup): Promise<GroupRow>;
    update(userId: string, id: string, patch: GroupPatch): Promise<GroupRow | null>;
    delete(userId: string, id: string): Promise<GroupRow | null>;
  };

  providers: {
    list(userId: string): Promise<ProviderRow[]>;
    create(values: NewProvider): Promise<ProviderRow>;
    update(userId: string, id: string, patch: ProviderPatch): Promise<ProviderRow | null>;
    delete(userId: string, id: string): Promise<ProviderRow | null>;
  };

  conditional: {
    create(values: NewConditional): Promise<ConditionalRow>;
    /** Every user's active orders (the engine loads them at start). */
    listActive(): Promise<ConditionalRow[]>;
    /** The user's orders, newest first: the active ones, or all. */
    list(userId: string, all: boolean): Promise<ConditionalRow[]>;
    countActive(userId: string): Promise<number>;
    /** Moves an active order to triggered; null when it was no longer active (it fires once). */
    claim(id: string): Promise<ConditionalRow | null>;
    update(id: string, patch: ConditionalPatch): Promise<ConditionalRow | null>;
    /** Cancels the user's order while active; null otherwise. */
    cancel(userId: string, id: string): Promise<ConditionalRow | null>;
    /** Cancels the active orders of a group except one; the canceled rows. */
    cancelGroup(userId: string, group: string, exceptId: string): Promise<ConditionalRow[]>;
  };

  settings: {
    list(userId: string): Promise<UserSettingRow[]>;
    get(userId: string, key: string): Promise<UserSettingRow | null>;
    put(userId: string, key: string, value: unknown): Promise<{ row: UserSettingRow; created: boolean }>;
    putMany(userId: string, entries: Array<[string, unknown]>): Promise<void>;
    delete(userId: string, key: string): Promise<void>;
    getWidget(widgetId: string, userId: string): Promise<WidgetSettingRow | null>;
    putWidget(widgetId: string, userId: string, settings: unknown): Promise<{ row: WidgetSettingRow; created: boolean }>;
  };

  /** Sealed text only: services/userSecrets.ts seals a value before it comes here and opens what it reads. */
  secrets: {
    get(userId: string, name: string): Promise<string | null>;
    put(userId: string, name: string, sealed: string): Promise<void>;
    delete(userId: string, name: string): Promise<void>;
  };

  /** Exchange accounts kept on this server, their keys as sealed text (keys/dbSource.ts). */
  credentials: {
    /** Oldest first. */
    list(userId: string): Promise<CredentialRow[]>;
    get(userId: string, id: string): Promise<CredentialRow | null>;
    insert(row: CredentialRow): Promise<CredentialRow>;
    /** Writes only while the row still holds `was`; null when it was changed or removed meanwhile. */
    update(userId: string, id: string, was: string, patch: CredentialPatch): Promise<CredentialRow | null>;
    /** False when there was no such row. */
    delete(userId: string, id: string): Promise<boolean>;
    /** Every row not sealed with this key, of all users (rotation). */
    sealedWithOther(keyId: string): Promise<CredentialRow[]>;
  };
}
