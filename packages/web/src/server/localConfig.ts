import { apiToken, localPageToken, setApiToken, setLocalPageToken } from './credentials';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** The server's form of a page token: URL-safe, 32 to 256 characters. */
const PAGE_TOKEN_IN_HASH = /(?:^#|&)page_token=([A-Za-z0-9_-]{32,256})(?:&|$)/;

/**
 * Local mode: the server on this machine serves the page.
 * - Its API token comes from GET /local-config (same-origin only, see the
 *   server's local.ts). It reads and writes the terminal but does not trade:
 *   any local process can ask for it.
 * - The page token, the one that trades, comes only in the fragment of the
 *   owner's `profitmaker open` link. It is kept for this origin and taken off
 *   the address bar at once. A saved one the server refuses (setup run again,
 *   the server no longer local) is dropped; a network failure keeps it.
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
  await checkPageToken(fetchImpl);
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

/** Drops a saved page token the server refuses; keeps it when the server cannot be reached. */
async function checkPageToken(fetchImpl: typeof fetch): Promise<void> {
  const page = localPageToken();
  if (!page) return;
  try {
    const res = await fetchImpl('/api/v2/commands/accounts.sources', { method: 'POST', headers: { authorization: `Bearer ${page}`, 'content-type': 'application/json' }, body: '{}' });
    if (res.status === 401 || res.status === 403 || res.status === 404) setLocalPageToken(null);
  } catch {
    // Offline for now: the token may still be good.
  }
}
