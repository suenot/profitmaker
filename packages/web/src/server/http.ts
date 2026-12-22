import type { ErrorCode } from '@profitmaker/types/contract';
import { EXPECT_MODE_HEADER } from '@profitmaker/types/server-mode';
import { randomId } from '../lib/ids';
import { pageMode } from './pageMode';
import { requestLog, type RequestError } from './requestLog';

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
  /** An order or a transfer that may have been carried out: check before sending it again. */
  readonly outcomeUnknown: boolean;
  constructor(code: ClientErrorCode, message: string, status: number, retryable: boolean, outcomeUnknown = false) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.outcomeUnknown = outcomeUnknown;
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
  /** The body carries a secret of its own (an exchange or service key): it needs the same channel as the access token, token or not. */
  carriesSecret?: boolean;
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
    const { code, message, retryable, outcome } = e as { code?: unknown; message?: unknown; retryable?: unknown; outcome?: unknown };
    if (typeof code === 'string') {
      return new ApiError(code as ErrorCode, typeof message === 'string' ? message : code, res.status, retryable === true, outcome === 'unknown');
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

async function send<T>(target: ServerTarget, method: HttpMethod, path: string, body: unknown, opts: RequestOptions, read: (res: Response) => Promise<T>): Promise<T> {
  const url = urlOf(target.baseUrl(), path, opts.query);
  const headers: Record<string, string> = { accept: 'application/json', 'x-client-id': CLIENT_ID };
  const mode = pageMode(target.baseUrl());
  if (mode) headers[EXPECT_MODE_HEADER] = mode;
  const ownSecret = opts.secretHeaders !== undefined && Object.keys(opts.secretHeaders).length > 0;
  if ((ownSecret || opts.carriesSecret) && !canSendToken(url)) {
    throw new ApiError('FORBIDDEN', `refusing to send credentials over plain HTTP to ${new URL(url).host}; use https`, 0, false);
  }
  if (ownSecret) Object.assign(headers, opts.secretHeaders);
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
  const finished = requestLog.start(method, url);
  let status: number | null = null;
  let failure: RequestError | null = null;
  // The deadline covers the body too: headers can arrive and the body stall.
  try {
    const res = await fetch(url, {
      method,
      headers,
      signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    status = res.status;
    return await read(res);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (opts.signal?.aborted) {
      failure = 'cancelled';
      throw err;
    }
    if (timeout.signal.aborted) {
      failure = 'timed out';
      throw new ApiError('TIMEOUT', 'the server did not answer in time', 0, true);
    }
    if (err instanceof SyntaxError) {
      failure = 'not JSON';
      throw new ApiError('INTERNAL', 'the server answered something that is not JSON', 0, false);
    }
    failure = 'no answer';
    throw new ApiError('NETWORK', err instanceof Error ? err.message : 'the server cannot be reached', 0, true);
  } finally {
    clearTimeout(timer);
    finished(status, failure);
  }
}
