import { errorBody } from '@profitmaker/types/contract';

/**
 * The last look at an answer before it leaves the server.
 *
 * 1. The body of any 500 that escapes a route is replaced. Elysia renders an
 *    unhandled throw as status 500 with `error.message` as the body, which is
 *    how a Postgres unique-violation ("duplicate key value violates unique
 *    constraint ...") or a connection string reaches the client verbatim.
 * 2. A refusal under /api/v2/ that Elysia wrote itself (a body that is not JSON,
 *    a path that is not there) is plain text; it gets the contract shape, so a
 *    client can parse every answer of /api/v2 the same way (#383).
 *
 * This runs at the transport boundary rather than as a root `.onError` on
 * purpose: an Elysia error hook registered on the root instance takes precedence
 * over every per-route handler in the merged chain, so a root hook would
 * silently disable domain error mapping (ccxt → 404/400) across the whole app.
 * Here, anything a route mapped deliberately passes through untouched. Response
 * headers are carried over so CORS still applies to the rewritten error.
 */
export async function errorBoundary(res: Response, req: Request): Promise<Response> {
  if (res.status < 400) return res;
  const { pathname } = new URL(req.url);
  const v2 = pathname.startsWith('/api/v2/');
  const answer = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: res.status,
      headers: { ...Object.fromEntries(res.headers), 'content-type': 'application/json' },
    });

  if (res.status === 500) {
    let detail = await res.clone().text();
    // A failed drizzle query renders its BOUND PARAMS into the message, and for a
    // session lookup that includes the caller's bearer token — so scrub the
    // presented credential before it reaches the log, and cap the length.
    const bearer = req.headers.get('authorization')?.replace(/^Bearer /, '').trim();
    if (bearer) detail = detail.split(bearer).join('<redacted-token>');
    console.error(`[error] ${req.method} ${pathname}: ${detail.slice(0, 2000)}`);
    return answer(v2 ? { error: errorBody('INTERNAL', 'Internal server error.') } : { error: 'Internal server error' });
  }

  if (!v2 || res.headers.get('content-type')?.includes('json')) return res;
  if (res.status === 404) return answer({ error: errorBody('NOT_FOUND', `no ${req.method} ${pathname}`) });
  if (res.status === 400) return answer({ error: errorBody('BAD_REQUEST', 'the body is not valid JSON') });
  return res;
}
