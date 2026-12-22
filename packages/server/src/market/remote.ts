import { z } from 'zod';
import { readFileSync } from 'node:fs';
import {
  apiErrorSchema,
  candlesSchema,
  exchangesSchema,
  futuresStatsSchema,
  marketInfoSchema,
  orderBookSchema,
  providerCapabilitiesSchema,
  serverMessageSchema,
  symbolsSchema,
  tickerSchema,
  tradesSchema,
  type OrderBook,
} from '@profitmaker/types/contract';
import { applyDelta } from './book';
import { ContractError } from './errors';
import type { MarketProvider, StreamRequest, StreamUpdate } from './provider';
import { createStreamProvider, streamProviderConfigSchema, type StreamProviderDeps } from './stream/provider';

/**
 * A remote provider: any service that answers contract v1 on
 * `/api/v2/market/*` and `/api/v2/stream` (another Profitmaker server, a
 * stream or warehouse service). Configured by the server owner in the JSON
 * file named by PROFITMAKER_REMOTE_PROVIDERS. Its answers cross a trust
 * boundary, so every one is checked against the contract.
 */
export const remoteProviderConfigSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'lowercase letters, digits, - and _'),
  display_name: z.string().min(1).optional(),
  url: z.url({ protocol: /^https?$/ }),
  /** File holding the Bearer token; read once at start, never logged. */
  token_file: z.string().min(1).optional(),
  priority: z.number().int().default(150),
  timeout_ms: z.number().int().positive().max(60_000).default(10_000),
  capabilities: providerCapabilitiesSchema,
});
export type RemoteProviderConfig = z.output<typeof remoteProviderConfigSchema>;

export interface RemoteDeps {
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
}

type Query = Record<string, string | number | undefined>;

export function createRemoteProvider(config: RemoteProviderConfig, token: string | undefined, deps: RemoteDeps = {}): MarketProvider {
  const fetchFn = deps.fetch ?? fetch;
  const WS = deps.WebSocket ?? WebSocket;
  const base = config.url.endsWith('/') ? config.url : `${config.url}/`;
  const fail = (message: string) => ContractError.of('UPSTREAM_UNAVAILABLE', message, { provider: config.id });

  async function get<T>(path: string, query: Query, schema: z.ZodType<T>): Promise<T> {
    const url = new URL(`api/v2/market/${path}`, base);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    let res: Response;
    try {
      res = await fetchFn(url, {
        headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(config.timeout_ms),
      });
    } catch (error) {
      throw error instanceof Error && error.name === 'TimeoutError'
        ? ContractError.of('TIMEOUT', `remote provider ${config.id} did not answer in time`, { provider: config.id })
        : fail(`remote provider ${config.id} is unreachable`);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw fail(`remote provider ${config.id} answered with something other than JSON`);
    }
    if (!res.ok) {
      const parsed = apiErrorSchema.safeParse(body);
      if (parsed.success) throw new ContractError({ ...parsed.data.error, provider: config.id });
      throw fail(`remote provider ${config.id} answered ${res.status}`);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw fail(`remote provider ${config.id} answered outside contract v1`);
    return parsed.data;
  }

  const orNull = async <T>(p: Promise<T>): Promise<T | null> => {
    try {
      return await p;
    } catch (error) {
      if (error instanceof ContractError && error.body.code === 'NOT_FOUND') return null;
      throw error;
    }
  };

  return {
    id: config.id,
    displayName: config.display_name ?? config.id,
    kind: 'remote',
    priority: config.priority,
    capabilities: () => config.capabilities,

    async exchanges() {
      const caps = config.capabilities.exchanges;
      if (caps !== '*') return [...caps].sort();
      return (await get('exchanges', {}, exchangesSchema)).exchanges;
    },
    async symbols(exchange, market) {
      return (await get('symbols', { exchange, market }, symbolsSchema)).symbols;
    },
    marketInfo: (req) => orNull(get('info', { ...req }, marketInfoSchema)),
    ticker: (req) => get('ticker', { ...req }, tickerSchema),
    orderBook: (req) => get('orderbook', { ...req }, orderBookSchema),
    trades: (req) => get('trades', { ...req }, tradesSchema),
    candles: (req) => get('candles', { ...req }, candlesSchema),
    futuresStats: (req) => orNull(get('futures-stats', { ...req }, futuresStatsSchema)),
    stream: (req, signal) => remoteStream(config, token, WS, base, req, signal),
  };
}

async function* remoteStream(
  config: RemoteProviderConfig,
  token: string | undefined,
  WS: typeof WebSocket,
  base: string,
  req: StreamRequest,
  signal: AbortSignal,
): AsyncGenerator<StreamUpdate> {
  const url = new URL('api/v2/stream', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const queue: Array<StreamUpdate | ContractError> = [];
  let wake: (() => void) | null = null;
  const push = (item: StreamUpdate | ContractError) => {
    queue.push(item);
    wake?.();
  };
  const fail = (message: string) => ContractError.of('UPSTREAM_UNAVAILABLE', message, { provider: config.id });

  let topic: string | null = null;
  let book: OrderBook | null = null;
  let seq = -1;
  const ws = new WS(url.toString());
  ws.onopen = () => {
    if (token) ws.send(JSON.stringify({ op: 'auth', token }));
    const channel = { exchange: req.exchange, market: req.market, symbol: req.symbol, type: req.type, ...(req.timeframe ? { timeframe: req.timeframe } : {}) };
    ws.send(JSON.stringify({ op: 'subscribe', id: 'remote', channel }));
  };
  ws.onmessage = (event) => {
    let raw: unknown;
    try {
      raw = JSON.parse(String(event.data));
    } catch {
      push(fail(`remote provider ${config.id} sent something other than JSON`));
      return;
    }
    const parsed = serverMessageSchema.safeParse(raw);
    if (!parsed.success) {
      push(fail(`remote provider ${config.id} sent a message outside contract v1`));
      return;
    }
    const msg = parsed.data;
    switch (msg.op) {
      case 'subscribed':
        topic = msg.topic;
        break;
      case 'ticker':
      case 'trades':
      case 'candles':
        push({ type: msg.op, data: msg.data } as StreamUpdate);
        break;
      case 'book_snapshot':
        book = msg.data;
        seq = msg.seq;
        push({ type: 'orderbook', data: book });
        break;
      case 'book_delta':
        if (book === null || msg.data.seq !== seq + 1) {
          book = null;
          if (topic) ws.send(JSON.stringify({ op: 'resync', topic }));
          break;
        }
        book = applyDelta(book, msg.data);
        seq = msg.data.seq;
        push({ type: 'orderbook', data: book });
        break;
      case 'error':
        if (msg.fatal) push(new ContractError({ ...msg.error, provider: config.id }));
        break;
      default:
        break;
    }
  };
  ws.onerror = () => push(fail(`remote provider ${config.id} stream failed`));
  ws.onclose = () => push(fail(`remote provider ${config.id} closed the stream`));
  const onAbort = () => wake?.();
  signal.addEventListener('abort', onAbort);
  try {
    while (!signal.aborted) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = null;
      }
      while (queue.length > 0 && !signal.aborted) {
        const item = queue.shift()!;
        if (item instanceof ContractError) throw item;
        yield item;
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    try {
      ws.close();
    } catch {
      // already closed
    }
  }
}

type Env = Record<string, string | undefined>;

/** An entry without a kind answers contract v1. */
const configsSchema = z.array(
  z.preprocess(
    (entry) => (typeof entry === 'object' && entry !== null && !('kind' in entry) ? { ...entry, kind: 'contract' } : entry),
    z.discriminatedUnion('kind', [remoteProviderConfigSchema.extend({ kind: z.literal('contract') }), streamProviderConfigSchema]),
  ),
);

export interface LoadDeps extends RemoteDeps {
  /** What the providers of kind `stream` need from the server. */
  stream: StreamProviderDeps;
  readFile?: (path: string) => string;
}

/**
 * Remote providers from the file named by PROFITMAKER_REMOTE_PROVIDERS: a JSON
 * array of services that answer contract v1 ({@link RemoteProviderConfig}) and
 * of Stream brokers (`"kind": "stream"`). A bad file stops the start, so a typo
 * never silently drops a provider. Tokens are read from their files once.
 */
export function loadRemoteProviders(deps: LoadDeps, env: Env = process.env): MarketProvider[] {
  const path = env.PROFITMAKER_REMOTE_PROVIDERS?.trim();
  if (!path) return [];
  const read = deps.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let json: unknown;
  try {
    json = JSON.parse(read(path));
  } catch (error) {
    throw new Error(`PROFITMAKER_REMOTE_PROVIDERS: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = configsSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`PROFITMAKER_REMOTE_PROVIDERS: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const ids = new Set<string>();
  return parsed.data.map((config) => {
    if (ids.has(config.id)) throw new Error(`PROFITMAKER_REMOTE_PROVIDERS: duplicate id ${config.id}`);
    ids.add(config.id);
    let token: string | undefined;
    if (config.token_file) {
      try {
        token = read(config.token_file).trim() || undefined;
      } catch {
        throw new Error(`PROFITMAKER_REMOTE_PROVIDERS: cannot read the token file of ${config.id}`);
      }
    }
    return config.kind === 'stream' ? createStreamProvider(config, token, deps.stream) : createRemoteProvider(config, token, deps);
  });
}
