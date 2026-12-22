import { describe, expect, it } from 'vitest';
import { createRoot, createSignal, flush } from 'solid-js';
import type { ConditionalOrder } from '@profitmaker/types/contract';
import { endedMessage, noticeSignInEnd } from './signInNotice';

const order = (until: number | null, status = 'active') => ({ status, sign_in_until_ts_us: until }) as ConditionalOrder;

describe('the notice that the sign-in has ended', () => {
  it('counts the orders that will not fire', () => {
    expect(endedMessage([order(null), order(2000)], 1000)).toBe('Your sign-in has ended. Market data keeps updating, but orders and accounts need you to sign in.');
    expect(endedMessage([order(1000), order(500, 'canceled')], 1000)).toContain('1 order kept by the server will not fire until you do.');
    expect(endedMessage([order(0), order(900)], 1000)).toContain('2 orders kept by the server will not fire until you do.');
  });

  it('shows once when it ends on an open page, and goes away after a new sign-in', () => {
    const [state, setState] = createSignal<'in' | 'ended' | 'other'>('ended');
    const added: string[] = [];
    const removed: string[] = [];
    const notifications = {
      add: (n: { title: string }) => {
        added.push(n.title);
        return { id: `n${added.length}` } as never;
      },
      remove: (id: string) => void removed.push(id),
    };
    const dispose = createRoot((off) => {
      noticeSignInEnd({ state, orders: () => [], notifications });
      return off;
    });
    const go = (s: 'in' | 'ended' | 'other') => {
      setState(s);
      flush();
    };
    flush();
    expect(added).toEqual([]); // opened without a sign-in: the navbar asks for it
    go('in');
    go('other'); // over, and the page is asking for a new token
    go('ended');
    expect(added).toEqual(['Sign in again to trade']);
    go('in');
    expect(removed).toEqual(['n1']);
    go('ended');
    expect(added).toHaveLength(2);
    dispose();
  });
});
