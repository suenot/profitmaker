import { nowUs, type TsUs } from '../lib/time';

/**
 * The last requests this page sent to the server, for Data Provider Debug: in
 * memory only, oldest dropped first. An entry holds the method, the path, the
 * outcome and the time. Bodies and headers are never recorded, so the input of
 * a command (an exchange key, a service key) cannot end up here.
 */
export type RequestError = 'cancelled' | 'timed out' | 'no answer' | 'not JSON';

export interface RequestEntry {
  /** Counts up by one per request; the row key. */
  readonly id: number;
  readonly method: string;
  /** Path and query on the server, with the values of secret-looking parameters replaced. */
  readonly path: string;
  /** This browser's clock, measured in whole ms. */
  readonly started_us: TsUs;
  /** Until the answer was read to its end; null while it runs. */
  readonly duration_us: number | null;
  /** The HTTP status; null when no answer came (yet). */
  readonly status: number | null;
  /** Why there is no usable answer; null when there is one, a refusal included. */
  readonly error: RequestError | null;
}

export const MAX_REQUESTS = 300;

const SECRET_PARAM = /token|key|secret|sign|pass|auth|session|cookie|code|jwt/i;

/** The path and query of a request URL, without the values of parameters that may carry a secret. */
export function pathOf(url: string): string {
  const u = new URL(url);
  for (const name of new Set(u.searchParams.keys())) if (SECRET_PARAM.test(name)) u.searchParams.set(name, 'hidden');
  return u.pathname + u.search;
}

export type RequestLog = ReturnType<typeof createRequestLog>;

export function createRequestLog(opts: { max?: number; now?: () => TsUs; clock?: () => number } = {}) {
  const max = opts.max ?? MAX_REQUESTS;
  const now = opts.now ?? nowUs;
  /** A steady clock in ms: a duration does not jump when the wall clock is set. */
  const clock = opts.clock ?? (() => performance.now());
  let entries: readonly RequestEntry[] = [];
  let nextId = 1;
  return {
    /** Oldest first. A finished request is a new object, so a list keyed by the entry redraws only that row. */
    entries: () => entries,
    clear() {
      entries = [];
    },
    /** Records the start; call what it returns once, when the request is over. */
    start(method: string, url: string): (status: number | null, error: RequestError | null) => void {
      const from = clock();
      const entry: RequestEntry = { id: nextId++, method, path: pathOf(url), started_us: now(), duration_us: null, status: null, error: null };
      entries = [...entries.slice(Math.max(0, entries.length + 1 - max)), entry];
      return (status, error) => {
        // Dropped or cleared meanwhile: nothing to finish.
        if (!entries.includes(entry)) return;
        const done: RequestEntry = { ...entry, duration_us: Math.max(0, Math.round((clock() - from) * 1000)), status, error };
        entries = entries.map((e) => (e === entry ? done : e));
      };
    },
  };
}

/** The log of this page. */
export const requestLog = createRequestLog();

/** What the status column says. */
export function outcomeOf(e: RequestEntry): string {
  return e.duration_us === null ? 'waiting' : (e.error ?? String(e.status));
}

/** A request that went wrong. One the page itself cancelled did not. */
export function failed(e: RequestEntry): boolean {
  return e.error === null ? e.status !== null && e.status >= 400 : e.error !== 'cancelled';
}

/** Requests whose method, path or outcome holds every word of the filter. */
export function matching(entries: readonly RequestEntry[], filter: string): readonly RequestEntry[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((e) => {
    const text = `${e.method} ${e.path} ${outcomeOf(e)}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
