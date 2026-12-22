import { afterEach, describe, expect, it } from 'bun:test';
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/server';
import { COMMAND_NAMES, COMMANDS, isToolCommand } from '@profitmaker/types/contract';
import { ApiClient, MODULES_ADMIN_HEADER } from './client';
import { callTool, createMcpServer, toolDefinitions } from './server';

type Seen = { url: string; headers: Record<string, string>; body: unknown };
const realFetch = globalThis.fetch;

function stubFetch(status: number, body: unknown): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return seen;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const def = (tool: string) => toolDefinitions().find((d) => d.tool === tool)!;

describe('tools from the command catalog', () => {
  it('one tool per command with hints from the catalog, trade commands left out', () => {
    const defs = toolDefinitions();
    const tradable = COMMAND_NAMES.filter((n) => COMMANDS[n].access === 'trade');
    // Keys and trading stay out of MCP: an agent never sees an exchange key or places an order.
    expect(tradable).toEqual(['accounts.create', 'accounts.update', 'accounts.remove', 'accounts.grants', 'accounts.share', 'accounts.revoke', 'orders.place', 'orders.cancel', 'orders.cancelAll', 'orders.confirmProposal', 'conditional.create', 'conditional.cancel', 'account.setLeverage', 'account.transfer']);
    // An agent proposes orders; the owner confirms them in the page.
    expect(defs.some((d) => d.tool === 'orders_propose')).toBe(true);
    expect(defs.some((d) => d.tool === 'orders_confirm_proposal')).toBe(false);
    expect(defs).toHaveLength(COMMAND_NAMES.filter(isToolCommand).length);
    // A command that takes or removes a secret belongs to the terminal page: an agent only asks for what the key opens.
    expect(defs.filter((d) => d.command.startsWith('assetfeed.')).map((d) => d.command)).toEqual(['assetfeed.mentions', 'assetfeed.key']);
    expect(def('assetfeed_mentions').annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    // Of the order commands only proposing and rejecting a proposal are tools: placing stays with the owner.
    expect(defs.filter((d) => d.command.startsWith('orders.')).map((d) => d.command)).toEqual(['orders.propose', 'orders.rejectProposal']);
    expect(def('dashboards_delete').annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    expect(def('market_ticker').annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true, openWorldHint: true });
    expect(def('ui_get_state').description).toContain('Needs an open terminal page.');
    expect(def('modules_install').description).toContain('Operator only');
    expect(def('widgets_list_types').description).toContain('Call before widgets_add.');
  });

  it('a read-only server offers the reading tools only', () => {
    const defs = toolDefinitions({ readOnly: true });
    expect(defs.length).toBeGreaterThan(0);
    expect(defs.every((d) => d.spec.access === 'read')).toBe(true);
    expect(defs.some((d) => d.tool === 'orders_propose')).toBe(false);
  });

  it('a tool calls /api/v2/commands and returns structured content', async () => {
    const seen = stubFetch(200, { dashboards: [] });
    const api = new ApiClient({ baseUrl: 'http://x', token: 'bearer', modulesAdminToken: 'op' });
    const out = await callTool(api, def('dashboards_list'), {});
    expect(out).toEqual({ content: [{ type: 'text', text: JSON.stringify({ dashboards: [] }, null, 2) }], structuredContent: { dashboards: [] } });
    expect(seen[0]!.url).toBe('http://x/api/v2/commands/dashboards.list');
    expect(seen[0]!.headers.authorization).toBe('Bearer bearer');
    expect(seen[0]!.headers[MODULES_ADMIN_HEADER]).toBeUndefined();
  });

  it('the operator secret goes only to operator tools', async () => {
    const seen = stubFetch(200, { ok: true, result: {} });
    const api = new ApiClient({ baseUrl: 'http://x', token: 'bearer', modulesAdminToken: 'op' });
    await callTool(api, def('modules_enable'), { id: 'm' });
    expect(seen[0]!.headers[MODULES_ADMIN_HEADER]).toBe('op');
  });

  it('a failure is a tool error with the server code', async () => {
    stubFetch(503, { error: { code: 'NO_UI_CLIENT', message: 'No terminal page is connected.', retryable: false } });
    const api = new ApiClient({ baseUrl: 'http://x', token: 'bearer' });
    const out = await callTool(api, def('ui_get_state'), {});
    expect(out).toEqual({ isError: true, content: [{ type: 'text', text: 'NO_UI_CLIENT: No terminal page is connected.' }] });
  });

  it('a missing operator secret is named in the error', async () => {
    stubFetch(503, { error: 'module management disabled' });
    const api = new ApiClient({ baseUrl: 'http://x', token: 'bearer', modulesAdminToken: '' });
    const out = await callTool(api, def('modules_disable'), { id: 'm' });
    expect(out.content[0]!.text).toContain('PROFITMAKER_MODULES_ADMIN_TOKEN');
  });
});

describe('MCP protocol', () => {
  it('lists the tools with input and output schemas and calls one', async () => {
    stubFetch(200, { exchanges: ['binance'] });
    const server = createMcpServer(new ApiClient({ baseUrl: 'http://x', token: 't' }));
    const [client, serverSide] = InMemoryTransport.createLinkedPair();
    const answers = new Map<number, any>();
    client.onmessage = (m: any) => {
      if (m.id !== undefined) answers.set(m.id, m);
    };
    await server.connect(serverSide);
    await client.start();
    const ask = async (id: number, method: string, params: unknown) => {
      await client.send({ jsonrpc: '2.0', id, method, params } as any);
      for (let i = 0; i < 100 && !answers.has(id); i++) await new Promise((r) => setTimeout(r, 5));
      return answers.get(id);
    };
    const init = await ask(1, 'initialize', {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init.result?.serverInfo?.name ?? init.error).toBe('profitmaker');
    await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' } as any);
    const list = await ask(2, 'tools/list', {});
    const tools = list.result.tools as Array<{ name: string; inputSchema: any; outputSchema?: any; annotations?: any }>;
    expect(tools).toHaveLength(COMMAND_NAMES.filter(isToolCommand).length);
    const move = tools.find((t) => t.name === 'widgets_move')!;
    expect(move.inputSchema.required).toEqual(['widget_id', 'x', 'y']);
    expect(move.outputSchema?.type).toBe('object');
    expect(move.outputSchema?.$defs?.Widget?.properties?.position).toBeDefined();
    const call = await ask(3, 'tools/call', { name: 'market_exchanges', arguments: {} });
    expect(call.result.structuredContent).toEqual({ exchanges: ['binance'] });
    const bad = await ask(4, 'tools/call', { name: 'widgets_move', arguments: { widget_id: 'w' } });
    expect(bad.result?.isError ?? Boolean(bad.error)).toBe(true);
    await server.close();
  });
});
