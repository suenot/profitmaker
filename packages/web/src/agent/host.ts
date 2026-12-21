import type { AgentDock } from '@profitmaker/types/contract';
import { ApiError, request, type ServerTarget } from '../server/http';

/**
 * The agent host (repo profitmaker-agent) as this page reaches it: a loopback
 * server that runs the user's own Claude Code or Codex in a terminal. The
 * terminal server gives the page a dock token for it (POST /api/v2/agent/dock,
 * 15 minutes); the host checks that token and the page's origin. The types
 * below are the part of the host's contract the column uses.
 */

export type PresetId = 'claude' | 'codex';
export type AgentAccess = 'read' | 'write';

export interface AgentPreset {
  id: PresetId;
  label: string;
  /** Its CLI is installed on this computer. */
  available: boolean;
  /** Switched on in the policy. */
  enabled: boolean;
}

export interface AgentPolicy {
  presets: Record<PresetId, boolean>;
  access: AgentAccess;
  accounts: boolean;
  ttl_s: number;
}

export interface AgentSession {
  id: string;
  preset: PresetId;
  alive: boolean;
  exit_code: number | null;
  /** False when the agent lost its access to the terminal; null when that is not known. */
  connected: boolean | null;
}

export interface AgentStatus {
  version: string;
  presets: AgentPreset[];
  policy: AgentPolicy;
  max_sessions: number;
  sessions: AgentSession[];
}

/** The host's own error code, or OFFLINE when it does not answer or does not run. */
export class HostError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'HostError';
    this.code = code;
  }
}

/** A dock token this close to its end is renewed before the next call. */
const RENEW_MS = 30_000;
const TIMEOUT_MS = 20_000;

const offline = () => new HostError('OFFLINE', 'The agent host does not answer.');

async function errorOf(res: Response): Promise<HostError> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown } } | null;
  const { code, message } = body?.error ?? {};
  return new HostError(typeof code === 'string' ? code : 'INTERNAL', typeof message === 'string' ? message : `the agent host answered ${res.status}`);
}

export type AgentHost = ReturnType<typeof createAgentHost>;

export function createAgentHost(target: ServerTarget) {
  let held: AgentDock | null = null;
  let asking: Promise<AgentDock> | null = null;

  function dock(): Promise<AgentDock> {
    if (held && held.expires_ts_us / 1000 - Date.now() > RENEW_MS) return Promise.resolve(held);
    asking ??= request<AgentDock>(target, 'POST', '/api/v2/agent/dock', {})
      .then((d) => (held = d))
      .catch((err: unknown) => {
        // NOT_FOUND: no host has announced itself to the server.
        if (err instanceof ApiError && err.code !== 'NOT_FOUND' && err.code !== 'NETWORK' && err.code !== 'TIMEOUT') throw new HostError(err.code, err.message);
        throw offline();
      })
      .finally(() => (asking = null));
    return asking;
  }

  async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    for (let first = true; ; first = false) {
      const { url, token } = await dock();
      let res: Response;
      try {
        res = await fetch(url + path, {
          method,
          // Nothing else: the host's CORS answer allows these two headers only.
          headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        // A host that started again listens with a new key, on another port maybe: ask the server anew next time.
        held = null;
        throw offline();
      }
      if (res.status === 401 && first) {
        held = null;
        continue;
      }
      if (!res.ok) throw await errorOf(res);
      return (res.status === 204 ? undefined : await res.json()) as T;
    }
  }

  return {
    status: () => call<AgentStatus>('GET', '/api/v1/status'),
    setPolicy: (policy: AgentPolicy) => call<AgentPolicy>('PUT', '/api/v1/policy', policy),
    /** The live session of this agent, or a new one. */
    ensure: (preset: PresetId) => call<{ session: AgentSession; created: boolean }>('POST', '/api/v1/sessions/ensure', { preset }),
    end: (id: string) => call<void>('DELETE', `/api/v1/sessions/${encodeURIComponent(id)}`),
    /** Opens one terminal connection, once, within 30 seconds. */
    ticket: async (id: string) => (await call<{ ticket: string }>('POST', `/api/v1/sessions/${encodeURIComponent(id)}/tickets`, {})).ticket,
    terminalUrl: async () => `${(await dock()).url.replace(/^http/, 'ws')}/api/v1/terminal`,
  };
}
