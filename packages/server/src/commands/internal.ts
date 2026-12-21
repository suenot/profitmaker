import { ContractError } from '../market/errors';
import { markInternal } from '../middleware/internalRequest';
import type { ErrorCode } from '@profitmaker/types/contract';

/**
 * Commands that change terminal state run the existing v1 routes in-process,
 * so their checks, database writes and `state:changed` events stay in one
 * place. The request carries the caller's own credentials; it never leaves
 * the process.
 */

let handler: ((req: Request) => Promise<Response>) | null = null;

/** Wire in the Elysia app (index.ts) once it is built. */
export function setInternalHandler(fn: (req: Request) => Promise<Response>): void {
  handler = fn;
}

export interface CallerHeaders {
  authorization: string;
  clientId?: string;
  modulesAdminToken?: string;
}

const CODE_BY_STATUS: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'BAD_REQUEST',
  429: 'RATE_LIMITED',
  501: 'NOT_SUPPORTED',
  502: 'UPSTREAM_UNAVAILABLE',
  503: 'UPSTREAM_UNAVAILABLE',
  504: 'TIMEOUT',
};

/** Call a v1 route as the caller; a failure becomes a ContractError with the route's own message. */
export async function internalJson<T = any>(
  caller: CallerHeaders,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  opts: { operator?: boolean } = {},
): Promise<T> {
  if (!handler) throw ContractError.of('INTERNAL', 'the command runner is not wired');
  const headers: Record<string, string> = { authorization: caller.authorization, accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (caller.clientId) headers['x-client-id'] = caller.clientId;
  if (opts.operator && caller.modulesAdminToken) headers['x-modules-admin-token'] = caller.modulesAdminToken;
  const res = await handler(
    markInternal(new Request(`http://internal${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })),
  );
  const text = await res.text();
  let parsed: any;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!res.ok) {
    const code = CODE_BY_STATUS[res.status] ?? 'INTERNAL';
    const message =
      code === 'INTERNAL'
        ? 'Internal server error.'
        : typeof parsed?.error === 'string'
          ? parsed.error + (typeof parsed?.details === 'string' ? `: ${parsed.details}` : '')
          : typeof parsed?.message === 'string'
            ? parsed.message
            : `${method} ${path} answered ${res.status}`;
    throw ContractError.of(code, message);
  }
  return parsed as T;
}
