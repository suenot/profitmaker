/**
 * Local mode (PROFITMAKER_MODE=local): the server runs on the owner's machine,
 * on loopback only, and serves the web client from its own origin. Two guards
 * keep other sites and other machines out:
 * - a request whose Host is not this server's loopback name is refused, so a
 *   page that rebinds its own domain to 127.0.0.1 gets nothing (DNS rebinding);
 * - GET /local-config hands the page its API token only for a same-origin
 *   request, without CORS headers, so no other site can read the answer.
 */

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
