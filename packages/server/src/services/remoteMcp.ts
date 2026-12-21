import { createMcpHandler } from '@modelcontextprotocol/server';
import { ApiClient, createMcpServer } from '@profitmaker/mcp';
import { getBearerToken, getUserFromRequest } from '../middleware/requireUser';
import { agentGrantOf } from './agentTokens';

/**
 * Remote MCP (Streamable HTTP at /mcp): the owner's own Claude Code or
 * another MCP client reaches this terminal by URL with a Bearer token, the
 * same one the HTTP API takes (the API token, or an SSO token of
 * auth.marketmaker.cc). The tools are the stdio server's: one per catalog
 * command, none that trades or touches keys (an agent proposes orders, the
 * owner confirms them in the page). Each tool call goes through the server's
 * own command route with the caller's token, so every check of the API holds.
 * An agent session limited to reading is offered the reading tools only.
 */
export function createRemoteMcp(opts: { selfUrl: string }) {
  const handler = createMcpHandler(
    (ctx) => {
      const token = ctx.authInfo?.token;
      return createMcpServer(new ApiClient({ baseUrl: opts.selfUrl, ...(token ? { token } : {}) }), { readOnly: agentGrantOf(token)?.access === 'read' });
    },
    { legacy: 'stateless', onerror: (err) => console.warn('[mcp] request failed:', err.message) },
  );
  return async function remoteMcp(request: Request): Promise<Response> {
    const token = getBearerToken(request);
    if (!token || !(await getUserFromRequest(request))) {
      return Response.json(
        { error: 'A Bearer token is needed: the API token, or a MarketMaker sign-in token.' },
        { status: 401, headers: { 'www-authenticate': 'Bearer realm="profitmaker"' } },
      );
    }
    return handler.fetch(request, { authInfo: { token, clientId: 'bearer', scopes: [] } });
  };
}
