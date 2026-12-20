import { bool, oneOf, readConfig, type Schema } from '../config';

/** Order types the contract carries (orders.place, contract 1.4.0). */
export const ORDER_TYPES = [
  { id: 'market', label: 'Market' },
  { id: 'limit', label: 'Limit' },
] as const;
export type OrderType = (typeof ORDER_TYPES)[number]['id'];

/** Settings of one Place Order widget, saved in its config. */
export interface OrderFormConfig {
  /** The order type the form opens on. */
  defaultType: OrderType;
  /** Ask for a confirmation before an order is sent. */
  confirm: boolean;
  /** Post only is on by default for limit orders. */
  postOnly: boolean;
  /** Reduce only is on by default on derivatives markets. */
  reduceOnly: boolean;
}

export const ORDER_FORM_DEFAULTS: OrderFormConfig = { defaultType: 'market', confirm: false, postOnly: false, reduceOnly: false };

const SCHEMA: Schema<OrderFormConfig> = {
  defaultType: oneOf(ORDER_TYPES.map((t) => t.id)),
  confirm: bool,
  postOnly: bool,
  reduceOnly: bool,
};

export function readOrderFormConfig(raw: Readonly<Record<string, unknown>> | null | undefined): OrderFormConfig {
  return readConfig(raw, ORDER_FORM_DEFAULTS, SCHEMA);
}

/**
 * The settings a React Place Order kept in `order-form-widget-store`
 * ({ defaultOrderType, defaultTimeInForce, confirmBeforeSubmit, postOnly,
 * reduceOnly }) as a config patch. A Stop default opens on Market (no trigger
 * orders yet); the time in force is not carried by the contract and is dropped.
 */
export function legacyOrderFormConfig(settings: unknown): Partial<OrderFormConfig> {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
  const s = settings as Record<string, unknown>;
  const out: Partial<OrderFormConfig> = {};
  if (typeof s.defaultOrderType === 'string') out.defaultType = s.defaultOrderType === 'limit' ? 'limit' : 'market';
  if (typeof s.confirmBeforeSubmit === 'boolean') out.confirm = s.confirmBeforeSubmit;
  if (typeof s.postOnly === 'boolean') out.postOnly = s.postOnly;
  if (typeof s.reduceOnly === 'boolean') out.reduceOnly = s.reduceOnly;
  return out;
}
