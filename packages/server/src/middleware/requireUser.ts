import { validateSession } from '../services/auth';
import { getBootstrapUser } from '../services/bootstrapUser';
import { getSsoUserFromToken, verifySsoToken } from '../services/ssoAuth';
import { matchesApiToken } from '../services/apiToken';
import { isPageToken } from '../local';
import { agentGrantOf } from '../services/agentTokens';

export type AuthUser = { id: string; email: string; name: string | null };

/**
 * Extract and validate the user behind a Bearer token. Returns null if invalid.
 *
 * Resolution order: API_TOKEN (→ single-user bootstrap account, for agents/
 * scripts/curl; skipped entirely when no API_TOKEN is configured) → local
 * session token → SSO JWT from auth.marketmaker.cc (verified against its public
 * JWKS, auto-provisioning a per-user account on first login). Each path yields a
 * user row, so all user-scoped routes work unchanged regardless of how the
 * caller authenticated.
 */
export const getUserFromRequest = async (request: Request): Promise<AuthUser | null> => {
  const header = request.headers.get('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  // Local mode: the page's own token is the install's owner, as the API token is.
  // An agent session acts in the owner's terminal too; authGate and grantedAccess limit it.
  if (isPageToken(token) || matchesApiToken(token) || agentGrantOf(token)) return await getBootstrapUser();
  const session = await validateSession(token);
  if (session) return session;
  return await getSsoUserFromToken(token);
};

/** True when a local install's own page sent the request (its page token): the owner at the terminal. */
export const isLocalPageRequest = (request: Request): boolean => isPageToken(getBearerToken(request));

/** The user a request signed in as with email and password on this server; null for any other token. */
export const getLocalSessionFromRequest = async (request: Request): Promise<AuthUser | null> => {
  const token = getBearerToken(request);
  return token ? validateSession(token) : null;
};

/** Pull the raw Bearer token off a request, or null. */
export const getBearerToken = (request: Request): string | null => {
  const header = request.headers.get('authorization');
  return header?.startsWith('Bearer ') ? header.slice(7) : null;
};

/**
 * SSO context behind a request: the verified auth-service user id (JWT `sub`)
 * and the raw bearer token. Returns null unless the caller presented a valid SSO
 * JWT — the central-accounts flows are SSO-only (an API_TOKEN or local session
 * has no ecosystem identity to scope shared accounts or fetch central keys for).
 */
export const getSsoContextFromRequest = async (
  request: Request,
): Promise<{ ssoUserId: string; bearer: string } | null> => {
  const bearer = getBearerToken(request);
  if (!bearer) return null;
  const claims = await verifySsoToken(bearer);
  if (!claims) return null;
  return { ssoUserId: claims.userId, bearer };
};
