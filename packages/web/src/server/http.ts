import type { ErrorCode } from '@profitmaker/types/contract';
import { randomId } from '../lib/ids';

/**
 * HTTP to the Profitmaker server. Errors come as contract error bodies
 * (`{ error: { code, message, retryable } }`); the page branches on the
 * code, never on the message. A request that never got an answer is
 * NETWORK, one that waited too long is TIMEOUT.
 */

export type ClientErrorCode = ErrorCode | 'NETWORK';

export class ApiError extends Error {
  readonly code: ClientErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  constructor(code: ClientErrorCode, message: string, status: number, retryable: boolean) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

/** Identifies this page to the server, which sends it back as the origin of the state events it causes. */
export const CLIENT_ID = randomId('page-');

export interface ServerTarget {
  baseUrl: () => string;
  token: () => string | undefined;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Headers carrying a secret of their own (the modules operator token): sent only where the access token may go. */
  secretHeaders?: Record<string, string>;
}

export type HttpMethod = 'GET' | 'POST' | 'DELETE';

const DEFAULT_TIMEOUT_MS = 15_000;

function urlOf(base: string, path: string, query?: RequestOptions['query']): string {
  const url = new URL(base.replace(/\/+$/, '') + path);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  return url.toString();
}

async function errorOf(res: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const e = (body as { error?: unknown } | undefined)?.error;
  if (e && typeof e === 'object') {
    const { code, message, retryable } = e as { code?: unknown; message?: unknown; retryable?: unknown };
    if (typeof code === 'string') {
      return new ApiError(code as ErrorCode, typeof message === 'string' ? message : code, res.status, retryable === true);
    }
  }
  const message = typeof e === 'string' ? e : `the server answered ${res.status}`;
  const code: ErrorCode = res.status === 401 ? 'UNAUTHORIZED' : res.status === 403 ? 'FORBIDDEN' : res.status === 404 ? 'NOT_FOUND' : 'INTERNAL';
  return new ApiError(code, message, res.status, res.status >= 500);
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * The access token may travel only where nobody on the way can read it:
 * https, a loopback server, or the page's own origin (a page served over
 * plain HTTP already shares that channel).
 */
export function canSendToken(url: string, pageOrigin: string | undefined = globalThis.location?.origin): boolean {
  const u = new URL(url);
  return u.protocol === 'https:' || LOOPBACK.has(u.hostname) || u.origin === pageOrigin;
}

export async function request<T>(target: ServerTarget, method: HttpMethod, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  return send(target, method, path, body, opts, async (res) => {
    if (!res.ok) throw await errorOf(res);
    return (await res.json()) as T;
  });
}

/**
 * A request whose answer is read whatever its status: the server's CORS proxy
 * passes the upstream status through with its own envelope. The body is null
 * when it is not JSON. Network failures and timeouts still throw ApiError.
 */
export async function requestAny(target: ServerTarget, method: HttpMethod, path: string, body?: unknown, opts: RequestOptions & { carriesSecret?: boolean } = {}): Promise<{ status: number; body: unknown }> {
  // A request carrying a secret of its own (an outside API key) needs the
  // same channel as the access token, token or not.
  const url = urlOf(target.baseUrl(), path, opts.query);
  if (opts.carriesSecret && !canSendToken(url)) {
    throw new ApiError('FORBIDDEN', `refusing to send credentials over plain HTTP to ${new URL(url).host}; use https`, 0, false);
  }
  return send(target, method, path, body, opts, async (res) => {
    // Only a body that is not JSON reads as null: a stalled or broken body still fails.
    const text = await res.text();
    try {
      return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
    } catch {
      return { status: res.status, body: null };
    }
  });
}

async function send<T>(target: ServerTarget, method: HttpMethod, path: string, body: unknown, opts: RequestOptions, read: (res: Response) => Promise<T>): Promise<T> {
  const url = urlOf(target.baseUrl(), path, opts.query);
  const headers: Record<string, string> = { accept: 'application/json', 'x-client-id': CLIENT_ID };
  if (opts.secretHeaders && Object.keys(opts.secretHeaders).length > 0) {
    if (!canSendToken(url)) throw new ApiError('FORBIDDEN', `refusing to send credentials over plain HTTP to ${new URL(url).host}; use https`, 0, false);
    Object.assign(headers, opts.secretHeaders);
  }
  const token = target.token();
  if (token) {
    if (!canSendToken(url)) {
      throw new ApiError('FORBIDDEN', `refusing to send the access token over plain HTTP to ${new URL(url).host}; use https`, 0, false);
    }
    headers.authorization = `Bearer ${token}`;
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout.signal]) : timeout.signal;
  // The deadline covers the body too: headers can arrive and the body stall.
  try {
    const res = await fetch(url, {
      method,
      headers,
      signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return await read(res);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (opts.signal?.aborted) throw err;
    if (timeout.signal.aborted) throw new ApiError('TIMEOUT', 'the server did not answer in time', 0, true);
    if (err instanceof SyntaxError) throw new ApiError('INTERNAL', 'the server answered something that is not JSON', 0, false);
    throw new ApiError('NETWORK', err instanceof Error ? err.message : 'the server cannot be reached', 0, true);
  } finally {
    clearTimeout(timer);
  }
}
