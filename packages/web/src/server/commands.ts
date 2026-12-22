import type { CommandInput, CommandName, CommandOutput } from '@profitmaker/types/contract';
import { request, type RequestOptions, type ServerTarget } from './http';
import { orUnknownOutcome } from './unknownOutcome';

/**
 * Runs a command of the catalog on the server (`POST /api/v2/commands/:name`).
 * The command bus (3.21.0) sends commands over the stream when it is open and
 * falls back to this.
 */
export function runCommand<N extends CommandName>(
  target: ServerTarget,
  name: N,
  input: CommandInput<N>,
  opts: RequestOptions = {},
): Promise<CommandOutput<N>> {
  return request<CommandOutput<N>>(target, 'POST', `/api/v2/commands/${encodeURIComponent(name)}`, input, opts).catch((err: unknown) => {
    throw orUnknownOutcome(name, err);
  });
}
