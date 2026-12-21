import { createHash, randomBytes } from 'node:crypto';
import { asTsUs, nowUs, type AgentHost, type AgentToken, type AgentTokenRequest } from '@profitmaker/types/contract';
import { ContractError } from '../market/errors';
import { readAgentHost } from './agentHost';

/**
 * Tokens of agent sessions on a local install: one per session, asked for by
 * the agent host. A token acts as the install's owner through commands and
 * /mcp only (middleware/authGate), reads or also writes the terminal, sees the
 * local accounts when asked for, and never trades: an agent proposes an order,
 * the owner confirms it in the page.
 *
 * Kept in memory as hashes. A token ends when it is revoked or expires, when
 * its host stops or restarts, and when this server restarts.
 */

export interface AgentGrant {
  access: 'read' | 'write';
  accounts: boolean;
  expires_ts_us: number;
}

const PREFIX = 'pma_';
const MAX_LIVE = 32;
const live = new Map<string, AgentGrant & { host: string }>();

const hash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** Make a token for a session of the running host. */
export function createAgentToken(host: AgentHost, want: AgentTokenRequest, now: number = nowUs()): AgentToken {
  const hostHash = hash(host.key);
  for (const [k, g] of live) if (g.expires_ts_us <= now || g.host !== hostHash) live.delete(k);
  if (live.size >= MAX_LIVE) throw ContractError.of('CONFLICT', `at most ${MAX_LIVE} live agent tokens; end a session first`);
  const token = PREFIX + randomBytes(32).toString('base64url');
  const expires = asTsUs(now + want.ttl_s * 1_000_000);
  live.set(hash(token), { access: want.access, accounts: want.accounts, expires_ts_us: expires, host: hostHash });
  return { token, access: want.access, accounts: want.accounts, expires_ts_us: expires };
}

/** What a live agent token may do, or null for any other token. */
export function agentGrantOf(token: string | null | undefined, now: number = nowUs()): AgentGrant | null {
  if (!token?.startsWith(PREFIX)) return null;
  const key = hash(token);
  const grant = live.get(key);
  if (!grant) return null;
  const host = readAgentHost();
  if (grant.expires_ts_us <= now || !host || hash(host.key) !== grant.host) {
    live.delete(key);
    return null;
  }
  return grant;
}

/** The grant behind a request's Bearer token, or null when no agent sent it. */
export function agentGrantOfRequest(request: Request): AgentGrant | null {
  const header = request.headers.get('authorization');
  return header?.startsWith('Bearer ') ? agentGrantOf(header.slice(7)) : null;
}

/** End a token now. */
export function revokeAgentToken(token: string): boolean {
  return live.delete(hash(token));
}
