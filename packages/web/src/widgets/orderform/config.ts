import { MAX_DISTANCE_STEPS, type DistanceStep } from '@profitmaker/types/contract';
import { FIRST_STEPS, readSteps, stepDrafts } from '../../trading/steps';
import { bool, number, oneOf, readConfig, type Reader, type Schema } from '../config';

/** Order types of the form: market and limit go to the exchange (orders.place); stop is kept by the server until the price reaches it (conditional.create, contract 1.8.0). */
export const ORDER_TYPES = [
  { id: 'market', label: 'Market' },
  { id: 'limit', label: 'Limit' },
  { id: 'stop', label: 'Stop' },
] as const;
export type OrderType = (typeof ORDER_TYPES)[number]['id'];

/** Times in force of a limit order (orders.place, contract 1.5.0). */
export const TIMES_IN_FORCE = [
  { id: 'GTC', label: 'GTC', hint: 'Good till canceled: rest on the book until filled or canceled' },
  { id: 'IOC', label: 'IOC', hint: 'Immediate or cancel: fill what can be filled at once, cancel the rest' },
  { id: 'FOK', label: 'FOK', hint: 'Fill or kill: fill the whole order at once or cancel it' },
] as const;
export type TimeInForce = (typeof TIMES_IN_FORCE)[number]['id'];

/** Who keeps a stop, a take profit and a stop loss: the server (any exchange, trailing too) or the exchange itself (where it can, contract 1.9.0). */
export const KEEPERS = [
  { id: 'server', label: 'Server' },
  { id: 'exchange', label: 'Exchange' },
] as const;
export type Keeper = (typeof KEEPERS)[number]['id'];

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
  /** The time in force a limit order starts with. */
  timeInForce: TimeInForce;
  /** Who keeps stops and protection where the exchange can keep them too. */
  keepOn: Keeper;
  /** For how many days what the server keeps may fire without the owner's sign-in; 0 for not at all. */
  withoutSignInDays: number;
  /** The steps last sent with a take profit and with a stop loss set by time: what the form offers next. */
  tpSteps: DistanceStep[];
  slSteps: DistanceStep[];
}

export const ORDER_FORM_DEFAULTS: OrderFormConfig = { defaultType: 'market', confirm: false, postOnly: false, reduceOnly: false, timeInForce: 'GTC', keepOn: 'server', withoutSignInDays: 0, tpSteps: FIRST_STEPS, slSteps: FIRST_STEPS };

/** Saved steps, when the form could have sent them. */
const steps: Reader<DistanceStep[]> = (raw, fallback) => {
  if (!Array.isArray(raw) || !raw.every((s) => typeof s?.after_us === 'number' && typeof s.percent === 'number')) return fallback;
  const read = readSteps(stepDrafts(raw as DistanceStep[]));
  return 'error' in read || read.length > MAX_DISTANCE_STEPS ? fallback : read;
};

const SCHEMA: Schema<OrderFormConfig> = {
  defaultType: oneOf(ORDER_TYPES.map((t) => t.id)),
  confirm: bool,
  postOnly: bool,
  reduceOnly: bool,
  timeInForce: oneOf(TIMES_IN_FORCE.map((t) => t.id)),
  keepOn: oneOf(KEEPERS.map((k) => k.id)),
  withoutSignInDays: number(0, 365),
  tpSteps: steps,
  slSteps: steps,
};

export function readOrderFormConfig(raw: Readonly<Record<string, unknown>> | null | undefined): OrderFormConfig {
  return readConfig(raw, ORDER_FORM_DEFAULTS, SCHEMA);
}

/**
 * The settings a React Place Order kept in `order-form-widget-store`
 * ({ defaultOrderType, defaultTimeInForce, confirmBeforeSubmit, postOnly,
 * reduceOnly }) as a config patch. A Stop default opens on Market (no trigger
 * orders yet); a DAY time in force, which the contract does not carry, opens on GTC.
 */
export function legacyOrderFormConfig(settings: unknown): Partial<OrderFormConfig> {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
  const s = settings as Record<string, unknown>;
  const out: Partial<OrderFormConfig> = {};
  if (typeof s.defaultOrderType === 'string') out.defaultType = s.defaultOrderType === 'limit' ? 'limit' : 'market';
  if (typeof s.confirmBeforeSubmit === 'boolean') out.confirm = s.confirmBeforeSubmit;
  if (typeof s.postOnly === 'boolean') out.postOnly = s.postOnly;
  if (typeof s.reduceOnly === 'boolean') out.reduceOnly = s.reduceOnly;
  if (s.defaultTimeInForce === 'IOC' || s.defaultTimeInForce === 'FOK' || s.defaultTimeInForce === 'GTC') out.timeInForce = s.defaultTimeInForce;
  return out;
}
