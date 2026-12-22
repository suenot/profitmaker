import { createEffect } from 'solid-js';
import type { ConditionalOrder } from '@profitmaker/types/contract';
import { nowUs } from '../lib/time';
import type { Notifications } from '../state/notifications';

/** What the owner loses with the sign-in and how to get it back; the orders at risk are named, since nothing else says so. */
export function endedMessage(orders: readonly Pick<ConditionalOrder, 'status' | 'sign_in_until_ts_us'>[], now: number = nowUs()): string {
  const idle = orders.filter((o) => o.status === 'active' && typeof o.sign_in_until_ts_us === 'number' && o.sign_in_until_ts_us <= now).length;
  const said = 'Your sign-in has ended. Market data keeps updating, but orders and accounts need you to sign in.';
  if (idle === 0) return said;
  return `${said} ${idle === 1 ? '1 order kept by the server' : `${idle} orders kept by the server`} will not fire until you do.`;
}

/**
 * One notice when the sign-in ends while the page is open; it goes away once
 * the owner is signed in again. A page opened without a valid sign-in gives
 * none: the navbar already asks for it.
 */
export function noticeSignInEnd(opts: {
  state: () => 'in' | 'ended' | 'other';
  orders: () => readonly ConditionalOrder[];
  notifications: Pick<Notifications, 'add' | 'remove'>;
}): void {
  let wasIn = false;
  let shown: string | null = null;
  createEffect(opts.state, (state) => {
    if (state === 'in') {
      wasIn = true;
      if (shown) opts.notifications.remove(shown);
      shown = null;
    } else if (state === 'ended' && wasIn && !shown) {
      shown = opts.notifications.add({ type: 'warning', title: 'Sign in again to trade', message: endedMessage(opts.orders()), persistent: true }).id;
    }
  });
}
