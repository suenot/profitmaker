import { apiToken, setApiToken } from './credentials';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Local mode: the server on this machine serves the page and hands it its API
 * token at GET /local-config (same-origin only, see the server's local.ts).
 * On a loopback origin the page asks once at start and keeps the token, so
 * nobody pastes it. Anywhere else this does nothing. A newer token from the
 * server (secrets generated again) replaces the saved one.
 */
export async function adoptLocalConfig(loc: Pick<Location, 'hostname'> = location, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!LOOPBACK.has(loc.hostname)) return false;
  try {
    const res = await fetchImpl('/local-config', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) return false;
    const body = (await res.json()) as { token?: unknown };
    if (typeof body.token !== 'string' || !body.token) return false;
    if (apiToken() !== body.token) setApiToken(body.token);
    return true;
  } catch {
    // Not a local server (a dev server, a static host): the page asks for a token as usual.
    return false;
  }
}
