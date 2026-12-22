import { Elysia } from 'elysia';
import {
  COMMANDS,
  CONTRACT_VERSION,
  describeCommands,
  isCommandName,
  type CommandAccess,
  type CommandName,
} from '@profitmaker/types/contract';
import { ContractError } from '../market';
import { ownerOf } from '../market/queries';
import { getUserFromRequest } from '../middleware/requireUser';
import { checkExpectedMode } from '../providers/demoMode';
import { agentGrantOfRequest } from '../services/agentTokens';
import { parseInput, respond } from '../routes/v2';
import { handlers, type CommandContext } from './handlers';

/**
 * What a caller may do through commands. A signed-in caller reads and writes
 * its own terminal. Trading needs a person's own sign-in, the one its exchange
 * accounts belong to (ownerOf): SSO, or email and password on this server. API
 * tokens (CLI, MCP, an agent) get no trade grant: an agent proposes orders
 * (orders.propose) and the owner confirms them.
 * On a local install the page's own token trades (its keys are in the OS keychain),
 * and an agent session's token gets what the owner's policy gave it: read, or read and write,
 * but never a page-only command (runCommand): those take or remove the user's secrets.
 */
export async function grantedAccess(request: Request): Promise<ReadonlySet<CommandAccess>> {
  const agent = agentGrantOfRequest(request);
  if (agent) return new Set<CommandAccess>(agent.access === 'write' ? ['read', 'write'] : ['read']);
  const trades = (await ownerOf(request)) !== null;
  return new Set<CommandAccess>(trades ? ['read', 'write', 'trade'] : ['read', 'write']);
}

let catalog: ReturnType<typeof describeCommands> | null = null;

/** Run one command for an authenticated request. Throws ContractError. */
export async function runCommand(name: string, rawInput: unknown, request: Request): Promise<{ value: unknown; provider?: string }> {
  if (!isCommandName(name)) throw ContractError.of('NOT_FOUND', `unknown command '${name}'`);
  const spec = COMMANDS[name];
  const user = await getUserFromRequest(request);
  if (!user) throw ContractError.of('UNAUTHORIZED', 'sign in first');
  if (!(await grantedAccess(request)).has(spec.access)) throw ContractError.of('FORBIDDEN', `${name} needs ${spec.access} access`);
  if (spec.pageOnly && agentGrantOfRequest(request)) throw ContractError.of('FORBIDDEN', `${name} takes or removes a secret: do it in the terminal page`);
  if (spec.access === 'trade') {
    // A page that loaded in demo mode must not place a real order after a restart, nor the other way round (#201).
    const refusal = checkExpectedMode(request.headers);
    if (refusal) throw ContractError.of(refusal.code, refusal.message);
  }
  const input = parseInput(spec.input, rawInput ?? {});
  const ctx: CommandContext = {
    request,
    userId: user.id,
    caller: {
      authorization: request.headers.get('authorization') ?? '',
      clientId: request.headers.get('x-client-id') ?? undefined,
      modulesAdminToken: request.headers.get('x-modules-admin-token') ?? undefined,
    },
  };
  const handler = handlers[name] as (ctx: CommandContext, input: unknown) => Promise<{ value: unknown; provider?: string }>;
  const out = await handler(ctx, input);
  // Outputs are our own code: checked against the catalog outside production only.
  if (process.env.NODE_ENV !== 'production') {
    const checked = spec.output.safeParse(out.value);
    if (!checked.success) {
      console.error(`[commands] ${name} answered outside its output schema:`, checked.error.issues.slice(0, 3));
      throw ContractError.of('INTERNAL', `${name} answered outside its output schema`);
    }
  }
  return out;
}

export const commandRoutes = new Elysia({ prefix: '/api/v2/commands' })
  .get('/', () => {
    catalog ??= describeCommands();
    return { contract_version: CONTRACT_VERSION, commands: catalog };
  })
  .post('/:name', ({ params, body, request, set }) => respond(set, () => runCommand(params.name as CommandName, body, request)));
