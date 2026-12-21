import { bool, number, oneOf, readConfig, type Schema } from '../config';

export const DISPLAY_TYPES = [
  { id: 'table', label: 'Table' },
  { id: 'pie', label: 'Pie' },
] as const;
export type DisplayType = (typeof DISPLAY_TYPES)[number]['id'];

/** Settings of one User Balances widget, saved in its config. */
export interface UserBalancesConfig {
  /** One account's id, or 'all'. */
  accountId: string;
  displayType: DisplayType;
  /** Table: one section per account with its USD subtotal. */
  groupByAccount: boolean;
  showTotal: boolean;
  /** Hide balances worth less than `smallUsd`. */
  hideSmall: boolean;
  smallUsd: number;
}

export const USER_BALANCES_DEFAULTS: UserBalancesConfig = { accountId: 'all', displayType: 'table', groupByAccount: false, showTotal: true, hideSmall: false, smallUsd: 1 };

const SCHEMA: Schema<UserBalancesConfig> = {
  accountId: (raw, fallback) => (typeof raw === 'string' && raw !== '' ? raw : fallback),
  displayType: oneOf(DISPLAY_TYPES.map((t) => t.id)),
  groupByAccount: bool,
  showTotal: bool,
  hideSmall: bool,
  smallUsd: number(0),
};

export function readUserBalancesConfig(raw: Readonly<Record<string, unknown>> | null | undefined): UserBalancesConfig {
  return readConfig(raw, USER_BALANCES_DEFAULTS, SCHEMA);
}

/**
 * The settings a React User Balances kept in `user-balances-widget-store`
 * ({ showTotal, hideSmallAmounts, displayType, smallAmountThreshold,
 * selectedAccountId, groupByAccount }) as a config patch.
 */
export function legacyUserBalancesConfig(settings: unknown): Partial<UserBalancesConfig> {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
  const s = settings as Record<string, unknown>;
  const out: Partial<UserBalancesConfig> = {};
  if (typeof s.selectedAccountId === 'string' && s.selectedAccountId) out.accountId = s.selectedAccountId;
  if (s.displayType === 'table' || s.displayType === 'pie') out.displayType = s.displayType;
  if (typeof s.groupByAccount === 'boolean') out.groupByAccount = s.groupByAccount;
  if (typeof s.showTotal === 'boolean') out.showTotal = s.showTotal;
  if (typeof s.hideSmallAmounts === 'boolean') out.hideSmall = s.hideSmallAmounts;
  if (typeof s.smallAmountThreshold === 'number' && Number.isFinite(s.smallAmountThreshold) && s.smallAmountThreshold >= 0) out.smallUsd = s.smallAmountThreshold;
  return out;
}
