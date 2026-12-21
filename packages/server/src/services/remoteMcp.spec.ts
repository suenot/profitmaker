import { describe, expect, it, vi } from 'vitest';

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getBearerToken: (r: Request) => {
    const h = r.headers.get('authorization');
    return h?.startsWith('Bearer ') ? h.slice(7) : null;
  },
  getUserFromRequest: async (r: Request) => (r.headers.get('authorization') === 'Bearer good' ? { id: 'u1', email: 'u@x', name: null } : null),
}));

const { createRemoteMcp } = await import('./remoteMcp');
const mcp = createRemoteMcp({ selfUrl: 'http://127.0.0.1:9' });

const rpc = (body: unknown, token?: string) =>
  new Request('http://localhost/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spec', version: '1' } } };

describe('remote MCP at /mcp', () => {
  it('asks for a Bearer token the API takes', async () => {
    for (const token of [undefined, 'bad']) {
      const res = await mcp(rpc(INIT, token));
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain('Bearer');
    }
  });

  it('serves the terminal tools to a signed-in client, none that trades or touches keys', async () => {
    const init = await mcp(rpc(INIT, 'good'));
    expect(init.status).toBe(200);
    expect(await init.text()).toContain('"name":"profitmaker"');
    const list = await mcp(rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, 'good'));
    const text = await list.text();
    expect(text).toContain('dashboards_list');
    expect(text).not.toContain('orders_place');
    expect(text).not.toContain('accounts_create');
  });
});
