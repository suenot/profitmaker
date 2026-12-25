import type { ConditionalOrder } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import { formatDay, formatHourMinute } from '../lib/time';
import type { TradeTarget } from './orders';
import { stepsText } from './steps';

/**
 * Conditional orders the server keeps and fires (contract 1.8.0) as the
 * widgets show them: a label, a short tag for a ladder row, the price they
 * fire at and a cancel. Place Order, User Trading Data, the DOM Ladder and
 * the Scalper share these, so they agree on where an order sits.
 */

export const KIND_LABEL: Record<ConditionalOrder['kind'], string> = {
  take_profit: 'Take profit',
  stop_loss: 'Stop loss',
  trailing_stop: 'Trailing stop',
  trigger: 'Stop',
};

/** The tag on a ladder row. */
export const KIND_TAG: Record<ConditionalOrder['kind'], string> = {
  take_profit: 'TP',
  stop_loss: 'SL',
  trailing_stop: 'TS',
  trigger: 'STP',
};

/** The level of a trailing stop, as the server computes it: a sell trails below the best price, a buy above it. */
export function trailingLevel(o: Pick<ConditionalOrder, 'side' | 'trail_percent' | 'trail_amount'>, peak: number): number {
  const down = o.side === 'sell';
  if (o.trail_percent) return down ? peak * (1 - o.trail_percent / 100) : peak * (1 + o.trail_percent / 100);
  return down ? peak - (o.trail_amount ?? 0) : peak + (o.trail_amount ?? 0);
}

/**
 * The price an order fires at: its trigger price, or a trailing stop's level
 * behind the best price the server saw (it sends each new best price, at
 * most every few seconds). Null for a trailing stop before its first price.
 */
export function conditionalLevel(o: ConditionalOrder): number | null {
  if (o.kind !== 'trailing_stop') return o.trigger_price;
  return o.peak_price === null ? null : trailingLevel(o, o.peak_price);
}

/**
 * A price as the server holds it, whatever grid the widget groups by: every
 * significant digit (float noise dropped), thousands grouped on request.
 */
export function priceText(p: number, group = false): string {
  const s = String(Number(p.toPrecision(12)));
  if (!group || s.includes('e')) return s;
  const [int, frac] = s.split('.');
  return Number(int).toLocaleString('en-US') + (frac ? `.${frac}` : '');
}

/** "Stop loss: sell 0.5 at ≤ 97.0", "Trailing stop: sell 0.5, 2% behind 104.0"; the leverage of the order and all its steps come after it. */
export function conditionalLabel(o: ConditionalOrder, price: (p: number) => string, amount: (a: number) => string): string {
  const head = `${KIND_LABEL[o.kind]}: ${o.side} ${amount(o.amount)}`;
  const tail = `${o.leverage ? `, ${o.leverage}x` : ''}${o.steps ? ` (${stepsText(o.steps)})` : ''}`;
  if (o.kind !== 'trailing_stop') return `${head} at ${o.when === 'above' ? '≥' : '≤'} ${o.trigger_price !== null ? price(o.trigger_price) : '—'}${tail}`;
  const trail = o.trail_percent !== null ? `${o.trail_percent}%` : price(o.trail_amount ?? 0);
  return `${head}, ${trail} behind ${o.peak_price !== null ? price(o.peak_price) : 'the best price'}${tail}`;
}

/**
 * Said before setting an order where the server places it only on the owner's
 * sign-in (runtime feature conditional_needs_sign_in, contract 1.15.0).
 */
export const SIGN_IN_NOTE = 'It needs your sign-in. If that has ended, or our server has restarted since you last opened the terminal, the order fails when the price is reached.';

/** Whether the server needs the owner's MarketMaker sign-in to place what it keeps for this account: it holds the keys of its own accounts (contract 1.20.0). */
export function needsOwnerSignIn(
  features: { conditional_needs_sign_in?: boolean | undefined } | undefined,
  accounts: () => readonly { id: string; source?: string | undefined }[],
  accountId: string | undefined,
): boolean {
  return features?.conditional_needs_sign_in === true && (accounts().find((a) => a.id === accountId)?.source ?? 'auth') === 'auth';
}

/** An account whose keys its owner confirms (contract 1.21.0): the server cannot place anything for it later. */
export const isAttended = (accounts: readonly { id: string; attended?: boolean | undefined }[], accountId: string | undefined): boolean =>
  accounts.find((a) => a.id === accountId)?.attended === true;

const DAY_US = 86_400_000_000;
const USUAL_DAYS = [1, 7, 30, 90];

/** For how many days an order can be set to fire without a sign-in (contract 1.24.0): not at all, the usual terms this server allows, and its longest. */
export function daysWithoutSignIn(longestUs: number | undefined): number[] {
  const longest = Math.floor((longestUs ?? 0) / DAY_US);
  return longest > 0 ? [0, ...USUAL_DAYS.filter((d) => d < longest), longest] : [0];
}

/** The term chosen last time, or the nearest shorter one this server allows. */
export const allowedDays = (choices: readonly number[], chosen: number): number => Math.max(0, ...choices.filter((d) => d <= chosen));

/** The part of conditional.create that asks for the order's own permission; empty for an order that ends with the sign-in. */
export const withoutSignIn = (days: number): { without_sign_in_us?: number } => (days > 0 ? { without_sign_in_us: days * DAY_US } : {});

/** Said before setting an order that has its own permission. */
export const withoutSignInNote = (days: number): string =>
  `For ${days} ${days === 1 ? 'day' : 'days'} it fires even if you are signed out or our server has restarted. The permission ends with the order.`;

const at = (us: number, tz: string): string => `${formatDay(us, tz)} at ${formatHourMinute(us, tz)}`;

/** Until when the server can place an order it has just taken, as the end of a sentence; nothing where it needs no sign-in for it. */
export function firesUntil(o: Pick<ConditionalOrder, 'sign_in_until_ts_us' | 'without_sign_in_until_ts_us'>, tz: string): string {
  const end = o.sign_in_until_ts_us;
  const own = o.without_sign_in_until_ts_us;
  if (!end) return '';
  if (!own) return ` until your sign-in ends on ${at(end, tz)}`;
  return own >= end ? ` until ${at(own, tz)}, also after you sign out` : ` until your sign-in ends on ${at(end, tz)}, or ${at(own, tz)} if you sign out`;
}

/** What a kept order needs to fire, for its row in a list; nothing where it needs no sign-in. */
export function signInNeed(o: Pick<ConditionalOrder, 'sign_in_until_ts_us' | 'without_sign_in_until_ts_us'>, tz: string): string {
  if (o.sign_in_until_ts_us == null) return '';
  const own = o.without_sign_in_until_ts_us;
  return own ? `It fires until ${at(own, tz)} even if you are signed out.` : SIGN_IN_NOTE;
}

/** The active orders of one account and instrument. */
export function conditionalsOf(list: readonly ConditionalOrder[], t: TradeTarget | null): ConditionalOrder[] {
  if (!t) return [];
  return list.filter((o) => o.status === 'active' && o.account_id === t.account_id && o.exchange === t.exchange && o.market === t.market && o.symbol === t.symbol);
}

/**
 * Stops watching each order; nothing is sent to the exchange. The canceled
 * order the server answers goes into the bus list at once: over HTTP (the
 * stream not ready) no change event reaches this page.
 */
export async function cancelConditionals(bus: Pick<Bus, 'query'> & Partial<Pick<Bus, 'applyConditional'>>, ids: readonly string[]): Promise<{ canceled: number; failed: string[] }> {
  const failed: string[] = [];
  let canceled = 0;
  for (const id of ids) {
    try {
      const value = await bus.query('conditional.cancel', { id });
      bus.applyConditional?.(value);
      canceled++;
    } catch (err) {
      failed.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { canceled, failed };
}
