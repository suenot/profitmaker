import { z } from 'zod';
import { Command as Commander } from 'commander';
import { ApiClient, ApiError } from '@profitmaker/mcp';
import { COMMAND_NAMES, COMMANDS, type CommandName, type CommandSpec } from '@profitmaker/types/contract';

/**
 * The command catalog of @profitmaker/types as `profitmaker <domain> <verb>`
 * subcommands: `widgets.listTypes` is `profitmaker widgets list-types`. Flags
 * come from each input schema: `dashboard_id` is `--dashboard-id`; booleans
 * are `--flag [true|false]` (`--flag` alone is true); other values are
 * JSON-parsed when they look like JSON, so objects, arrays and numbers work.
 * The server runs the command, exactly as for MCP and the web client. Commands
 * of the terminal page alone are left out: they take a secret, and one typed
 * here would stay in the shell history.
 */
export function registerRegistryCommands(program: Commander): void {
  const groups = new Map<string, Commander>();

  for (const name of COMMAND_NAMES) {
    const spec: CommandSpec = COMMANDS[name];
    if (spec.pageOnly) continue;
    const [domain, verb] = name.split('.') as [string, string];
    let group = groups.get(domain);
    if (!group) {
      group = program.command(domain).description(`${domain} commands`);
      groups.set(domain, group);
    }

    const sub = group.command(kebab(verb)).description(spec.description);
    const shape = spec.input.shape as Record<string, z.ZodType>;

    for (const [key, schema] of Object.entries(shape)) {
      const flag = key.replace(/_/g, '-');
      const optional = schema.safeParse(undefined).success;
      const desc = schema.description ?? '';
      if (isBoolean(schema)) {
        // A value is optional, so `--flag false` turns a boolean off and a
        // required boolean stays required (#120).
        const spec = `--${flag} [true|false]`;
        if (optional) sub.option(spec, desc);
        else sub.requiredOption(spec, desc);
      } else if (optional) {
        sub.option(`--${flag} <value>`, desc);
      } else {
        sub.requiredOption(`--${flag} <value>`, desc);
      }
    }

    sub.action(async (opts: Record<string, unknown>) => {
      const input: Record<string, unknown> = {};
      for (const key of Object.keys(shape)) {
        const value = opts[camel(key)];
        if (value !== undefined) input[key] = coerce(value);
      }
      await runCommand(name, input);
    });
  }
}

async function runCommand(name: CommandName, rawInput: unknown): Promise<void> {
  const spec: CommandSpec = COMMANDS[name];
  const api = new ApiClient();
  try {
    const input = spec.input.parse(rawInput);
    const result = await api.command(name, input, { operator: spec.operator === true });
    process.stdout.write(JSON.stringify(result ?? { success: true }, null, 2) + '\n');
  } catch (err) {
    if (err instanceof z.ZodError) {
      process.stderr.write(`Invalid arguments: ${err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}\n`);
    } else if (err instanceof ApiError) {
      process.stderr.write(err.message + '\n');
    } else {
      process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n');
    }
    process.exitCode = 1;
  }
}

// --- helpers -----------------------------------------------------------------

/** The schema under optional, nullable and default wrappers. */
function unwrap(schema: z.ZodType): z.ZodType {
  let s: z.ZodType = schema;
  while (s instanceof z.ZodOptional || s instanceof z.ZodNullable || s instanceof z.ZodDefault) {
    s = (s as unknown as { _zod: { def: { innerType: z.ZodType } } })._zod.def.innerType;
  }
  return s;
}

function isBoolean(schema: z.ZodType): boolean {
  const s = unwrap(schema);
  return s instanceof z.ZodBoolean || (s instanceof z.ZodLiteral && [...s.values].every((v) => typeof v === 'boolean'));
}

/** `listTypes` -> `list-types` for the subcommand name. */
function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

/** commander camelCases `--dashboard-id` to `dashboardId`. */
function camel(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

/** Parse JSON-looking values so objects, arrays, numbers and booleans come through. */
function coerce(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (t === '') return v;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null') return null;
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.parse(t);
    } catch {
      /* fall through */
    }
  }
  return v;
}
