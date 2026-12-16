/**
 * Log of every REST request the terminal makes (#36). installFetchLog() wraps
 * the global fetch once at startup; each call is recorded with its method, URL
 * (secret query values masked), status and duration. Times are integer
 * microseconds: started_us from the wall clock, duration_us from
 * performance.now(), so their real precision is the browser's timer resolution.
 * The log keeps the last MAX_ENTRIES requests in memory only.
 */

export interface RequestLogEntry {
  id: number;
  method: string;
  url: string;
  started_us: number;
  /** Set when the request settled. */
  duration_us?: number;
  status?: number;
  ok?: boolean;
  /** Network failure or abort: the request has no status. */
  error?: string;
}

export const MAX_ENTRIES = 300;
const NOTIFY_MS = 250;

const SECRET_PARAM = /token|key|secret|sign|pass|auth|session|cookie|code|jwt/i;

/** The URL with values of secret-looking query parameters replaced by ***. */
export const redactUrl = (raw: string, base?: string): string => {
  let url: URL;
  try {
    url = new URL(raw, base ?? (typeof location !== 'undefined' ? location.href : 'http://localhost/'));
  } catch {
    return raw;
  }
  let changed = false;
  for (const name of [...url.searchParams.keys()]) {
    if (SECRET_PARAM.test(name)) {
      url.searchParams.set(name, '***');
      changed = true;
    }
  }
  if (url.username || url.password) {
    url.username = '';
    url.password = '';
    changed = true;
  }
  if (!changed) return raw;
  return url.toString().replace(/%2A%2A%2A/g, '***');
};

let entries: RequestLogEntry[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

const notify = () => {
  notifyTimer = null;
  for (const listener of listeners) listener();
};

const scheduleNotify = () => {
  notifyTimer ??= setTimeout(notify, NOTIFY_MS);
};

/** Sends pending change notifications now instead of after NOTIFY_MS. */
export const flushRequestLog = (): void => {
  if (notifyTimer) clearTimeout(notifyTimer);
  notify();
};

const add = (entry: RequestLogEntry) => {
  entries = entries.length >= MAX_ENTRIES ? [...entries.slice(entries.length - MAX_ENTRIES + 1), entry] : [...entries, entry];
  scheduleNotify();
};

const settle = (id: number, patch: Partial<RequestLogEntry>) => {
  const i = entries.findIndex((e) => e.id === id);
  if (i === -1) return; // dropped from the ring or cleared meanwhile
  entries = entries.slice();
  entries[i] = { ...entries[i], ...patch };
  scheduleNotify();
};

export const subscribeRequestLog = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Oldest first. A new array after every change, so it is safe as a React snapshot. */
export const getRequestLog = (): readonly RequestLogEntry[] => entries;

export const clearRequestLog = (): void => {
  entries = [];
  flushRequestLog();
};

const INSTALLED = Symbol.for('profitmaker.requestLog.installed');

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type FetchHost = { fetch: FetchFn; [INSTALLED]?: boolean };

const describe = (input: RequestInfo | URL, init?: RequestInit) => {
  const isRequest = typeof Request !== 'undefined' && input instanceof Request;
  const url = isRequest ? input.url : String(input);
  const method = (init?.method ?? (isRequest ? input.method : 'GET')).toUpperCase();
  return { url, method };
};

/** Wraps host.fetch (globalThis by default) once; later calls do nothing. */
export const installFetchLog = (host: FetchHost = globalThis as unknown as FetchHost): void => {
  if (host[INSTALLED] || typeof host.fetch !== 'function') return;
  const original = host.fetch.bind(host);
  const logged: FetchFn = async (input, init) => {
    const { url, method } = describe(input, init);
    const id = nextId++;
    const t0 = performance.now();
    add({ id, method, url: redactUrl(url), started_us: Math.round(Date.now()) * 1_000 });
    const elapsed = () => Math.max(0, Math.round((performance.now() - t0) * 1_000));
    try {
      const response = await original(input, init);
      settle(id, { duration_us: elapsed(), status: response.status, ok: response.ok });
      return response;
    } catch (error) {
      settle(id, { duration_us: elapsed(), error: error instanceof Error ? error.name === 'AbortError' ? 'aborted' : error.message : String(error) });
      throw error;
    }
  };
  // Keep extra members of the platform fetch (Bun's fetch.preconnect, say).
  host.fetch = Object.assign(logged, host.fetch);
  host[INSTALLED] = true;
};
