import { apiToken, localPageToken, setApiToken, setLocalPageToken } from './credentials';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const PAGE_TOKEN_IN_HASH = /(?:^#|&)page_token=([0-9a-f]{32,128})(?:&|$)/;

/**
 * Local mode: the server on this machine serves the page.
 * - Its API token comes from GET /local-config (same-origin only, see the
 *   server's local.ts). It reads and writes the terminal but does not trade:
 *   any local process can ask for it.
 * - The page token, the one that trades, comes only in the fragment of the
 *   owner's `profitmaker open` link. It is kept for this origin and taken off
 *   the address bar at once. A saved one the server no longer knows (setup run
 *   again) is dropped, so the page falls back to the API token.
 * Anywhere but a loopback origin this does nothing.
 */
export async function adoptLocalConfig(
  loc: Pick<Location, 'hostname' | 'hash' | 'pathname' | 'search'> = location,
  fetchImpl: typeof fetch = fetch,
  clearHash: (path: string) => void = (path) => history.replaceState(null, '', path),
): Promise<boolean> {
  if (!LOOPBACK.has(loc.hostname)) return false;
  const given = PAGE_TOKEN_IN_HASH.exec(loc.hash ?? '')?.[1];
  if (given) {
    setLocalPageToken(given);
    clearHash(`${loc.pathname}${loc.search}`);
  }
  try {
    const res = await fetchImpl('/local-config', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) return false;
    const body = (await res.json()) as { token?: unknown };
    if (typeof body.token !== 'string' || !body.token) return false;
    if (apiToken() !== body.token) setApiToken(body.token);
    const page = localPageToken();
    if (page) {
      const check = await fetchImpl('/api/v2/commands/accounts.sources', { method: 'POST', headers: { authorization: `Bearer ${page}`, 'content-type': 'application/json' }, body: '{}' });
      if (check.status === 401 || check.status === 403) setLocalPageToken(null);
    }
    return true;
  } catch {
    // Not a local server (a dev server, a static host): the page asks for a token as usual.
    return false;
  }
}
