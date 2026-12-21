/**
 * Local mode (PROFITMAKER_MODE=local): the server runs on the owner's machine,
 * on loopback only, and serves the web client from its own origin. Two guards
 * keep other sites and other machines out:
 * - a request whose Host is not this server's loopback name is refused, so a
 *   page that rebinds its own domain to 127.0.0.1 gets nothing (DNS rebinding);
 * - GET /local-config hands the page its API token only for a same-origin
 *   request, without CORS headers, so no other site can read the answer.
 *
 * Trading needs the page token (PROFITMAKER_PAGE_TOKEN in state/env, mode 600).
 * It never leaves the server through an endpoint: any local process, another
 * OS user's included, can call /local-config. The owner's own `profitmaker
 * open` hands it to the page in the URL fragment, which reaches no server.
 * The API token of /local-config is what the CLI and an agent use: it reads
 * and writes the terminal but neither trades nor reads exchange accounts.
 */

let pageToken: string | null = null;

/** A page token's form: URL-safe, 32 to 256 characters (setup writes 64 hex digits). The CLI and the page check the same. */
export const PAGE_TOKEN_FORM = /^[A-Za-z0-9_-]{32,256}$/;

/** The page token of a local server: PROFITMAKER_PAGE_TOKEN. Null without a valid one, and outside local mode: then nothing trades locally. */
export function initPageToken(env: Record<string, string | undefined> = process.env, local = true): string | null {
  const given = env.PROFITMAKER_PAGE_TOKEN?.trim();
  return (pageToken = local && given && PAGE_TOKEN_FORM.test(given) ? given : null);
}

/** Whether this local server has a page token, so its page can trade. */
export const hasPageToken = (): boolean => pageToken !== null;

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
export function localConfigResponse(req: Request, opts: { port: number; token: string | null }): Response {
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
  return Response.json({ token: opts.token }, { headers: { 'cache-control': 'no-store' } });
}
