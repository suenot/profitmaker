import { createEffect, createMemo, createSignal } from 'solid-js';
import type { SignalList } from '@profitmaker/types/contract';
import { ApiError } from '../../server/http';
import type { Bus } from '../../sync/bus';

/** The rules move once a day, after the US close: this only has to notice it. */
export const SIGNALS_POLL_MS = 5 * 60_000;

export interface SignalsFilter {
  /** One US ticker; every rule without it. */
  symbol?: string | undefined;
  days: number;
}

interface SignalsView {
  list: SignalList | null;
  /** idle: no filter. off: the server has no signals. error: nothing could be read yet. */
  status: 'idle' | 'loading' | 'ready' | 'off' | 'signed_out' | 'denied' | 'error';
  /** Why the last read failed; signals read before it stay. */
  error: string | null;
}

const IDLE: SignalsView = { list: null, status: 'idle', error: null };
const REFUSED: Readonly<Record<string, SignalsView['status']>> = { NOT_SUPPORTED: 'off', UNAUTHORIZED: 'signed_out', FORBIDDEN: 'denied' };

export interface SignalsFeed {
  view: () => SignalsView;
  /** Tries again now, after an error. */
  retry: () => void;
}

/** Signals of one filter, kept up to date while the filter is not null and the owner lives. */
export function createSignalsFeed(bus: Bus, filter: () => SignalsFilter | null): SignalsFeed {
  const [view, setView] = createSignal<SignalsView>(IDLE);
  let now: SignalsView = IDLE;
  const put = (next: SignalsView) => {
    now = next;
    setView(() => next);
  };

  // One run per filter: an answer for a filter that has been left is dropped.
  let run = 0;
  let active: SignalsFilter | null = null;

  const read = async (id: number) => {
    if (!active || now.status === 'off') return;
    try {
      const list = await bus.query('signals.list', active);
      if (id === run) put({ list, status: 'ready', error: null });
    } catch (e) {
      if (id !== run) return;
      const refused = e instanceof ApiError ? REFUSED[e.code] : undefined;
      if (refused) return put({ ...IDLE, status: refused });
      put({ list: now.list, status: now.list ? 'ready' : 'error', error: e instanceof Error ? e.message : String(e) });
    }
  };

  const key = createMemo(() => {
    const f = filter();
    return f && JSON.stringify([f.symbol ?? null, f.days]);
  });
  createEffect(key, (k) => {
    const id = ++run;
    if (k === null) {
      active = null;
      put(IDLE);
      return;
    }
    const [symbol, days] = JSON.parse(k) as [string | null, number];
    active = { ...(symbol ? { symbol } : {}), days };
    put({ ...IDLE, status: 'loading' });
    void read(id);
    const timer = setInterval(() => void read(id), SIGNALS_POLL_MS);
    return () => {
      clearInterval(timer);
      run++;
    };
  });

  return {
    view,
    retry() {
      if (!active) return;
      put({ ...now, status: now.list ? 'ready' : 'loading', error: null });
      void read(run);
    },
  };
}
