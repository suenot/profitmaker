import { errorBody, HTTP_STATUS_BY_ERROR, type ErrorBody } from '@profitmaker/types/contract';
import { validateSession } from '../services/auth';
import { matchesApiToken } from '../services/apiToken';
import { isPageToken } from '../local';
import { getSsoUserFromToken } from '../services/ssoAuth';
import { isAgentHostKey } from '../services/agentHost';
import { agentGrantOf } from '../services/agentTokens';
import { recordRequestIdentity } from '../modules/requestIdentity';
import { isInternalRequest } from './internalRequest';

type Refusal = { error: string | ErrorBody };

/**
 * The root auth gate, registered as `onBeforeHandle` in src/index.ts (BEFORE
 * every route plugin is merged in, so it covers all of them).
 *
 * Resolution order: skip-listed paths → server-to-server API_TOKEN → local
 * session token → SSO JWT. On the session/SSO paths the resolved caller is
 * recorded on the Request (see modules/requestIdentity) so the module
 * dispatcher can later mint `x-pm-user-*` headers — the only identity modules
 * ever see. The SSO path also records the JWT's verified roles; they are
 * host-internal (used by privileged routes) and never forwarded to modules.
 * API_TOKEN callers are services, not users: nothing is recorded.
 *
 * A refusal on /api/v2 is the contract error body, as its routes answer; the
 * other routes keep a plain string.
 *
 * On a local install an agent session's token reaches commands only (what it
 * may run is decided there), and the agent host's key only asks for such
 * tokens.
 *
 * Kept as a standalone function (not inline in index.ts) so the gate — the
 * security boundary of the whole HTTP surface — is unit-testable without
 * booting the server.
 */
export async function authGate({
  request,
  set,
}: {
  request: Request;
  set: { status?: number | string };
}): Promise<Refusal | undefined> {
  const pathname = new URL(request.url).pathname;
  const refuse = (code: 'UNAUTHORIZED' | 'FORBIDDEN', message: string): Refusal => {
    set.status = HTTP_STATUS_BY_ERROR[code];
    return { error: pathname.startsWith('/api/v2/') ? errorBody(code, message) : message };
  };

  // Skip auth for health, auth routes, and static files
  if (pathname === '/health' || pathname === '/api/runtime' || pathname.startsWith('/api/auth')) return;
  if (!pathname.startsWith('/api/')) return;

  const authHeader = request.headers.get('authorization');
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;

  if (!token) return refuse('UNAUTHORIZED', 'Access token required');

  // Allow server-to-server API_TOKEN (no-op when none is configured), and a local install's page token
  if (matchesApiToken(token) || isPageToken(token)) return;

  // An agent session: commands, ending its own token, and what a command it runs asks of this server in-process.
  if (agentGrantOf(token)) {
    const commands = pathname === '/api/v2/commands' || pathname.startsWith('/api/v2/commands/');
    if (commands || pathname === '/api/v2/agent/tokens/self' || isInternalRequest(request)) return;
    return refuse('FORBIDDEN', 'An agent token works through /api/v2/commands and /mcp only');
  }
  // The local agent host's key opens one route.
  if (pathname === '/api/v2/agent/tokens' && isAgentHostKey(token)) return;

  // Allow valid local user session token. A local session carries no
  // auth-service identity (validateSession does not expose the users.sso_user_id
  // link), so authUserId is minted as null — same semantics as the socket
  // path's billing user. It carries no roles either: roles exist only on the
  // SSO path, where the verified JWT asserts them.
  const user = await validateSession(token);
  if (user) {
    recordRequestIdentity(request, { userId: user.id, authUserId: null, roles: null });
    return;
  }

  // Allow a valid SSO JWT from auth.marketmaker.cc (verified via public JWKS).
  // Roles ride along from the live claims so a role change applies at the next
  // token; they stay host-internal (see requestIdentity).
  const ssoUser = await getSsoUserFromToken(token);
  if (ssoUser) {
    recordRequestIdentity(request, {
      userId: ssoUser.id,
      authUserId: ssoUser.authUserId,
      roles: ssoUser.roles,
    });
    return;
  }

  return refuse('FORBIDDEN', 'Invalid token');
}
