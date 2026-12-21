import { readFileSync, statSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { agentHostSchema, asTsUs, nowUs, type AgentDock, type AgentHost } from '@profitmaker/types/contract';

/**
 * The agent host of a local install (repo profitmaker-agent): a second
 * loopback process that runs the owner's Claude Code or Codex. It announces
 * itself in PROFITMAKER_HOME/agent/host.json with a key of its own.
 *
 * The page never sends its trading page token to the host's port, where any
 * local process could be listening while the host is down. It asks this server
 * for a dock token instead: signed with the host's key, so only the real host
 * can check it, short-lived, and good for nothing on this server.
 */

let hostFile: string | null = null;

/** Local mode only: where the host announces itself. Null turns the agent host off. */
export function initAgentHost(home: string | null): void {
  hostFile = home === null ? null : join(home, 'agent', 'host.json');
}

/** The running host, or null: no file, a file another user could read or wrote, or a bad one. */
export function readAgentHost(): AgentHost | null {
  if (!hostFile) return null;
  try {
    if (process.platform !== 'win32') {
      const s = statSync(hostFile);
      if ((s.mode & 0o077) !== 0 || s.uid !== process.getuid?.()) return null;
    }
    const parsed = agentHostSchema.safeParse(JSON.parse(readFileSync(hostFile, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** True for the running host's own key (compared in constant time). */
export function isAgentHostKey(token: string | null | undefined): boolean {
  const host = token ? readAgentHost() : null;
  return host !== null && timingSafeEqual(digest(token!), digest(host.key));
}

/** How long a dock token opens the host; the page asks for a new one when it ends. */
const DOCK_TTL_US = 15 * 60 * 1_000_000;

/** What the page needs to reach the host. The host checks the token with the same HMAC. */
export function createDock(host: AgentHost, now: number = nowUs()): AgentDock {
  const expires = asTsUs(now + DOCK_TTL_US);
  const mac = createHmac('sha256', host.key).update(`dock:${expires}`).digest('base64url');
  return { url: host.url, token: `${expires}.${mac}`, expires_ts_us: expires };
}
