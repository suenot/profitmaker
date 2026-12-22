import { McpServer, type ToolAnnotations } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { COMMAND_NAMES, COMMANDS, isToolCommand, toolNameOf, withToolNames, type CommandName, type CommandSpec } from '@profitmaker/types/contract';
import pkg from '../package.json';
import { ApiClient, ApiError } from './client';

/** One MCP tool per catalog command. */
export interface ToolDefinition {
  tool: string;
  command: CommandName;
  spec: CommandSpec;
  annotations: ToolAnnotations;
  description: string;
}

const ACCESS_NOTE: Record<CommandSpec['access'], string> = {
  read: 'Reads only.',
  write: 'Changes the terminal.',
  trade: 'Places or changes orders.',
};

/**
 * The tools, built from the command catalog of @profitmaker/types. Trade
 * commands are left out: the server gives API tokens no trade grant, and an
 * agent proposes orders for the user to confirm, it does not place them. So are
 * the commands of the terminal page alone, which take a secret: a key has no
 * place in a conversation. With `readOnly` the commands that change the
 * terminal are left out too.
 */
export function toolDefinitions({ readOnly = false }: { readOnly?: boolean } = {}): ToolDefinition[] {
  const offered = (command: CommandName) => isToolCommand(command) && (!readOnly || COMMANDS[command].access === 'read');
  return COMMAND_NAMES.filter(offered).map((command) => {
    const spec: CommandSpec = COMMANDS[command];
    const notes = [ACCESS_NOTE[spec.access]];
    if (spec.target === 'ui') notes.push('Needs an open terminal page.');
    if (spec.operator) notes.push('Operator only: PROFITMAKER_MODULES_ADMIN_TOKEN or an admin token.');
    return {
      tool: toolNameOf(command),
      command,
      spec,
      description: `${withToolNames(spec.description)} ${notes.join(' ')}`,
      annotations: {
        title: spec.title,
        readOnlyHint: spec.access === 'read',
        destructiveHint: spec.destructive === true,
        idempotentHint: spec.access === 'read',
        openWorldHint: command.startsWith('market.') || command.startsWith('account.') || command.startsWith('modules.') || command.startsWith('assetfeed.'),
      },
    };
  });
}

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/** Run one tool: the server does the work; errors come back as tool errors with the server's code. */
export async function callTool(api: ApiClient, def: ToolDefinition, args: unknown): Promise<ToolResult> {
  try {
    const result = await api.command<Record<string, unknown>>(def.command, args ?? {}, { operator: def.spec.operator === true });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
  } catch (err) {
    const text = err instanceof ApiError || err instanceof Error ? err.message : String(err);
    return { isError: true, content: [{ type: 'text', text }] };
  }
}

/**
 * The Profitmaker MCP server (MCP SDK v2, spec 2026-07-28). Every catalog
 * command is one tool with its input and output schema; the tool calls
 * `POST /api/v2/commands/:name` on the terminal server.
 */
export function createMcpServer(api: ApiClient = new ApiClient(), opts: { readOnly?: boolean } = {}): McpServer {
  const server = new McpServer(
    { name: 'profitmaker', version: pkg.version },
    {
      instructions:
        'Drive a Profitmaker trading terminal: dashboards, widgets, instrument groups, market data and the open page. Read before you change: dashboards_list, widgets_list, ui_get_state. Ask the user before destructive tools.',
    },
  );
  for (const def of toolDefinitions(opts)) {
    server.registerTool(
      def.tool,
      {
        title: def.spec.title,
        description: def.description,
        inputSchema: def.spec.input,
        outputSchema: def.spec.output,
        annotations: def.annotations,
      },
      (args: unknown) => callTool(api, def, args) as never,
    );
  }
  return server;
}

/** Serve MCP over stdio. Returns when the transport closes. */
export async function runStdio(api?: ApiClient): Promise<void> {
  const server = createMcpServer(api);
  await server.connect(new StdioServerTransport());
}
