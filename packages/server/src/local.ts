/**
 * Local mode (PROFITMAKER_MODE=local): the server runs on the owner's machine,
 * on loopback only, and serves the web client from its own origin. Two guards
 * keep other sites and other machines out:
 * - a request whose Host is not this server's loopback name is refused, so a
 *   page that rebinds its own domain to 127.0.0.1 gets nothing (DNS rebinding);
 * - GET /local-config hands the page its API token only for a same-origin
 *   request, without CORS headers, so no other site can read the answer.
 *
 * The page also gets a page token of its own. It alone gets trade access:
 * the API token is what the CLI and an agent use, and they only propose orders.
 */

let pageToken: string | null = null;

/** The page token of a local server: PROFITMAKER_PAGE_TOKEN, else a random one for this run. Null outside local mode. */
export function initPageToken(env: Record<string, string | undefined> = process.env, local = true): string | null {
  if (!local) return (pageToken = null);
  const given = env.PROFITMAKER_PAGE_TOKEN?.trim();
  if (given && given.length >= 32) return (pageToken = given);
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return (pageToken = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''));
}

/** True for the local page token (compared in constant time). */
export function isPageToken(token: string | null | undefined): boolean {
  const want = pageToken;
  if (!want || !token || token.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

/** The Host values of this server: its loopback names with its port. */
export function ownHosts(port: number): ReadonlySet<string> {
  return new Set(LOOPBACK_NAMES.map((h) => `${h}:${port}`));
}

/** True for a request addressed to this server by a loopback name. */
export function hostAllowed(req: Request, port: number): boolean {
  return ownHosts(port).has((req.headers.get('host') ?? '').toLowerCase());
}

/** A listen address that is loopback, or the reason it is not. */
export function loopbackListenHost(value: string | undefined): string {
  const host = value?.trim() || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error(`PROFITMAKER_MODE=local listens on loopback only; LISTEN_HOST=${host} is not loopback`);
  }
  return host;
}

/**
 * GET /local-config: `{ token }` for the page this server serves, 404 for
 * anyone else (another Host, a cross-site or same-site request from another
 * port, a foreign Origin) or when no API token is set.
 */
export function localConfigResponse(req: Request, opts: { port: number; token: string | null; pageToken?: string | null }): Response {
  const notFound = () => new Response('not found', { status: 404 });
  if (!opts.token || !hostAllowed(req, opts.port)) return notFound();
  const site = req.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return notFound();
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      if (!ownHosts(opts.port).has(new URL(origin).host.toLowerCase())) return notFound();
    } catch {
      return notFound();
    }
  }
  return Response.json({ token: opts.token, ...(opts.pageToken ? { page_token: opts.pageToken } : {}) }, { headers: { 'cache-control': 'no-store' } });
}
