import type { DocHost } from '../persist/host';
import { isRow } from './sanitize';

/**
 * How this page reaches its server and how it fetches market data. The page
 * knows one server: the Profitmaker server, which picks the data providers.
 * The API token is a credential and stays out of this document.
 */
export interface FetchSettings {
  /** websocket: the stream, falling back to REST; rest: polling only. */
  method: 'websocket' | 'rest';
  /** The provider live data comes from where it carries the market; null: the server picks and fails over. */
  provider: string | null;
  /** Poll intervals of the REST fallback, ms. */
  rest_intervals_ms: { trades: number; candles: number; orderbook: number; balance: number; ticker: number };
}

export interface ConnectionDoc {
  /** null: the default server (VITE_SERVER_URL, this origin, or localhost:3001 in dev). */
  server_url: string | null;
  fetch: FetchSettings;
}

export const CONNECTION_VERSION = 1;

export const DEFAULT_FETCH: FetchSettings = {
  method: 'websocket',
  provider: null,
  rest_intervals_ms: { trades: 1000, candles: 5000, orderbook: 500, balance: 30_000, ticker: 5000 },
};

/** The ticker interval saved by older versions. No setting ever changed it, so it follows the default. */
const OLD_TICKER_MS = 600_000;

const interval = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 100 ? Math.round(v) : fallback);

export function sanitizeFetch(v: unknown): FetchSettings {
  const row = isRow(v) ? v : {};
  const intervals = isRow(row.rest_intervals_ms) ? row.rest_intervals_ms : {};
  const d = DEFAULT_FETCH.rest_intervals_ms;
  return {
    method: row.method === 'rest' ? 'rest' : 'websocket',
    provider: typeof row.provider === 'string' && row.provider.trim() ? row.provider.trim() : null,
    rest_intervals_ms: {
      trades: interval(intervals.trades, d.trades),
      candles: interval(intervals.candles, d.candles),
      orderbook: interval(intervals.orderbook, d.orderbook),
      balance: interval(intervals.balance, d.balance),
      ticker: intervals.ticker === OLD_TICKER_MS ? d.ticker : interval(intervals.ticker, d.ticker),
    },
  };
}

export function normalizeServerUrl(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  try {
    const url = new URL(v.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function loadConnection(data: unknown, version: number): ConnectionDoc | undefined {
  if (version !== CONNECTION_VERSION || !isRow(data)) return undefined;
  return { server_url: normalizeServerUrl(data.server_url), fetch: sanitizeFetch(data.fetch) };
}

/** VITE_SERVER_URL, else this origin in a production build, else the dev server. */
export function defaultServerUrl(): string {
  const fromEnv = import.meta.env.VITE_SERVER_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  if (typeof window !== 'undefined' && window.location?.origin && !import.meta.env.DEV) return window.location.origin;
  return 'http://localhost:3001';
}

export type Connection = ReturnType<typeof createConnection>;

export function createConnection(host: DocHost) {
  const doc = host.define<ConnectionDoc>({
    name: 'connection',
    version: CONNECTION_VERSION,
    initial: () => ({ server_url: null, fetch: structuredClone(DEFAULT_FETCH) }),
    load: loadConnection,
  });
  return {
    doc,
    state: doc.state,
    serverUrl: () => doc.state.server_url ?? defaultServerUrl(),
    setServerUrl(url: string | null) {
      const next = url === null ? null : normalizeServerUrl(url);
      doc.update((d) => {
        d.server_url = next;
      });
    },
    setFetch(next: { method?: FetchSettings['method']; provider?: string | null; rest_intervals_ms?: Partial<FetchSettings['rest_intervals_ms']> }) {
      // Merge inside the draft: two calls in one tick both land.
      doc.update((d) => {
        const merged = sanitizeFetch({
          method: next.method ?? d.fetch.method,
          provider: next.provider === undefined ? d.fetch.provider : next.provider,
          rest_intervals_ms: { ...d.fetch.rest_intervals_ms, ...next.rest_intervals_ms },
        });
        d.fetch.method = merged.method;
        d.fetch.provider = merged.provider;
        Object.assign(d.fetch.rest_intervals_ms, merged.rest_intervals_ms);
      });
    },
  };
}
