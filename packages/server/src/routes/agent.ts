import { Elysia } from 'elysia';
import { agentTokenRequestSchema } from '@profitmaker/types/contract';
import { ContractError } from '../market/errors';
import { getBearerToken, isLocalPageRequest } from '../middleware/requireUser';
import { createDock, isAgentHostKey, readAgentHost } from '../services/agentHost';
import { createAgentToken, revokeAgentToken } from '../services/agentTokens';
import { parseInput, respond } from './v2';

/**
 * The agent host of a local install (services/agentHost.ts):
 * - POST /dock, by the page's own token: the host's address and a dock token;
 * - POST /tokens, by the host's key: a token for one agent session;
 * - DELETE /tokens/self, by an agent token: ends it.
 */
export const agentRoutes = new Elysia({ prefix: '/api/v2/agent' })
  .post('/dock', ({ request, set }) =>
    respond(set, async () => {
      if (!isLocalPageRequest(request)) throw ContractError.of('FORBIDDEN', "the agent column needs a local install's own page (profitmaker open)");
      const host = readAgentHost();
      if (!host) throw ContractError.of('NOT_FOUND', 'the agent host is not running');
      set.headers['cache-control'] = 'no-store';
      return { value: createDock(host) };
    }),
  )
  .post('/tokens', ({ body, request, set }) =>
    respond(set, async () => {
      const host = readAgentHost();
      if (!host || !isAgentHostKey(getBearerToken(request))) throw ContractError.of('FORBIDDEN', 'only the running agent host asks for agent tokens');
      const want = parseInput(agentTokenRequestSchema, body);
      set.headers['cache-control'] = 'no-store';
      return { value: createAgentToken(host, want) };
    }),
  )
  .delete('/tokens/self', ({ request, set }) =>
    respond(set, async () => {
      const token = getBearerToken(request);
      return { value: { revoked: token !== null && revokeAgentToken(token) } };
    }),
  );
