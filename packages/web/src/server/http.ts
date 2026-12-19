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
}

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

export async function request<T>(target: ServerTarget, method: 'GET' | 'POST', path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', 'x-client-id': CLIENT_ID };
  const token = target.token();
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout.signal]) : timeout.signal;
  let res: Response;
  try {
    res = await fetch(urlOf(target.baseUrl(), path, opts.query), {
      method,
      headers,
      signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    if (timeout.signal.aborted) throw new ApiError('TIMEOUT', 'the server did not answer in time', 0, true);
    throw new ApiError('NETWORK', err instanceof Error ? err.message : 'the server cannot be reached', 0, true);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as T;
}
