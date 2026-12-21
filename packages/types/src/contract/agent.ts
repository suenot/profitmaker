import { z } from 'zod';
import { tsUsSchema } from './time';

/**
 * The local agent host (repo profitmaker-agent): it runs the owner's own
 * Claude Code or Codex next to the terminal. The server and the host are two
 * processes of one OS user; host.json in PROFITMAKER_HOME/agent is how the
 * host announces itself, and its key is what the two of them share.
 */
export const agentHostSchema = z
  .object({
    url: z
      .string()
      .regex(/^http:\/\/127\.0\.0\.1:\d{1,5}$/)
      .describe('Address of the agent host, loopback only.'),
    key: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .describe('Random key of this run of the host. It signs dock tokens and lets the host ask for agent tokens; it never reaches a page.'),
    version: z.string().max(50),
    started_ts_us: tsUsSchema,
  })
  .meta({ id: 'AgentHost', description: 'PROFITMAKER_HOME/agent/host.json (mode 600), written by a running agent host and removed when it stops.' });
export type AgentHost = z.infer<typeof agentHostSchema>;

export const agentDockSchema = z
  .object({
    url: z.string().describe('Address of the agent host.'),
    token: z.string().describe('Dock token for the host: <expires_ts_us>.<base64url HMAC-SHA256 of "dock:<expires_ts_us>" with the host key>. Only the host can check it, and it opens nothing else.'),
    expires_ts_us: tsUsSchema,
  })
  .meta({ id: 'AgentDock', description: "Answer of POST /api/v2/agent/dock: how a local install's own page reaches the agent host." });
export type AgentDock = z.infer<typeof agentDockSchema>;

export const agentAccessSchema = z
  .enum(['read', 'write'])
  .describe('read: market data and the terminal, changing nothing. write: also changes the terminal and proposes orders. Neither places orders.');

/** Longest life of an agent token: a week. */
export const MAX_AGENT_TOKEN_TTL_S = 7 * 24 * 3600;

export const agentTokenRequestSchema = z
  .object({
    access: agentAccessSchema,
    accounts: z.boolean().describe('Also reads the local exchange accounts: list, balances, orders, positions. Never their keys.'),
    ttl_s: z.number().int().min(60).max(MAX_AGENT_TOKEN_TTL_S).default(12 * 3600),
  })
  .meta({ id: 'AgentTokenRequest', description: 'Input of POST /api/v2/agent/tokens, sent by the agent host once per session.' });
export type AgentTokenRequest = z.infer<typeof agentTokenRequestSchema>;

export const agentTokenSchema = z
  .object({
    token: z.string().describe('Bearer token for /mcp and /api/v2/commands.'),
    access: agentAccessSchema,
    accounts: z.boolean(),
    expires_ts_us: tsUsSchema,
  })
  .meta({ id: 'AgentToken', description: 'A token of one agent session. It dies when revoked, when it expires, and with the host or the server that made it.' });
export type AgentToken = z.infer<typeof agentTokenSchema>;
