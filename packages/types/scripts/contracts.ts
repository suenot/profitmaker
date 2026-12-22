/**
 * Writes the JSON Schema copy of contract v1 to docs/contracts/v<major>/, one
 * file per schema with an id, plus index.json. `--check` writes nothing and
 * exits 1 when the committed files differ from the zod schemas (CI).
 *
 *   bun run contracts:build
 *   bun run contracts:check
 */
import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { COMMAND_NAMES, COMMANDS, CONTRACT_MAJOR, CONTRACT_VERSION, describeCommands, isToolCommand, toolNameOf, withToolNames, type CommandSpec } from '../src/contract';

const outDir = resolve(import.meta.dir, `../../../docs/contracts/v${CONTRACT_MAJOR}`);
const check = process.argv.includes('--check');
const mcpDoc = resolve(import.meta.dir, '../../../docs/mcp.md');
const TABLE_START = '<!-- tools:start (bun run contracts:build writes this table from the command catalog) -->';
const TABLE_END = '<!-- tools:end -->';

/** The MCP tool and CLI reference table, from the command catalog. */
export function renderToolTable(): string {
  const rows = COMMAND_NAMES.map((name) => {
    const c: CommandSpec = COMMANDS[name];
    const shape = c.input.shape as Record<string, z.ZodType>;
    const fields = Object.entries(shape)
      .map(([key, s]) => (s.safeParse(undefined).success ? `${key}?` : `\`${key}\``))
      .join(', ');
    const [domain, verb] = name.split('.') as [string, string];
    const cli = `${domain} ${verb.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
    const flags = [c.access, c.target === 'ui' ? 'page' : null, c.destructive ? 'destructive' : null, c.operator ? 'operator' : null, c.pageOnly ? 'page only' : null]
      .filter(Boolean)
      .join(', ');
    // Trade commands are not MCP tools (an agent will propose orders, the user places them); they need a terminal page's SSO sign-in.
    // Those of the page alone take a secret: they are no CLI subcommands either.
    const tool = isToolCommand(name) ? `\`${toolNameOf(name)}\`` : `— (terminal only, not an MCP tool)`;
    return `| ${tool} | ${c.pageOnly ? '—' : `\`${cli}\``} | ${flags} | ${fields || '—'} | ${withToolNames(c.description).replace(/\|/g, '\\|')} |`;
  });
  return [
    TABLE_START,
    '',
    '| Tool | CLI | Kind | Input | What it does |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    `_${COMMAND_NAMES.filter(isToolCommand).length} MCP tools. ${COMMAND_NAMES.filter((n) => COMMANDS[n].access === 'trade').length} trade commands need the sign-in of a user in the terminal page: they are not MCP tools, and the CLI with an API token is refused. ${COMMAND_NAMES.filter((n) => (COMMANDS[n] as CommandSpec).pageOnly).length} commands take or remove a secret: only the terminal page offers them._`,
    '',
    TABLE_END,
  ].join('\n');
}

function withToolTable(doc: string): string {
  const start = doc.indexOf(TABLE_START);
  const end = doc.indexOf(TABLE_END);
  if (start < 0 || end < start) throw new Error('docs/mcp.md has no tools:start/tools:end markers');
  return doc.slice(0, start) + renderToolTable() + doc.slice(end + TABLE_END.length);
}

/** Every schema of the contract with an id, as JSON Schema files. */
export function renderContract(): Map<string, string> {
  const { schemas } = z.toJSONSchema(z.globalRegistry, {
    target: 'draft-2020-12',
    // Input view: objects stay open to fields a newer minor version adds.
    io: 'input',
    uri: (id) => `${id}.schema.json`,
  });
  const files = new Map<string, string>();
  const ids = Object.keys(schemas).sort();
  for (const id of ids) files.set(`${id}.schema.json`, `${JSON.stringify(schemas[id], null, 2)}\n`);
  // The command catalog with inline JSON Schemas: what MCP and the CLI build from.
  files.set('commands.json', `${JSON.stringify({ contract_version: CONTRACT_VERSION, commands: describeCommands() }, null, 2)}\n`);
  files.set(
    'index.json',
    `${JSON.stringify({ contract_version: CONTRACT_VERSION, schemas: ids.map((id) => `${id}.schema.json`), commands: 'commands.json' }, null, 2)}\n`,
  );
  return files;
}

if (import.meta.main) {
  const files = renderContract();
  const present = existsSync(outDir) ? readdirSync(outDir).filter((f) => f.endsWith('.json')) : [];

  if (check) {
    const problems: string[] = [];
    for (const [name, text] of files) {
      const path = join(outDir, name);
      if (!existsSync(path)) problems.push(`missing: ${name}`);
      else if (readFileSync(path, 'utf8') !== text) problems.push(`differs: ${name}`);
    }
    for (const name of present) if (!files.has(name)) problems.push(`not in the schemas: ${name}`);
    const doc = readFileSync(mcpDoc, 'utf8');
    if (withToolTable(doc) !== doc) problems.push('docs/mcp.md: the tool table differs from the command catalog');
    if (problems.length > 0) {
      console.error(`docs/contracts/v${CONTRACT_MAJOR} is out of date. Run bun run contracts:build.\n  ${problems.join('\n  ')}`);
      process.exit(1);
    }
    console.log(`docs/contracts/v${CONTRACT_MAJOR}: ${files.size} files match the schemas (contract ${CONTRACT_VERSION}).`);
  } else {
    mkdirSync(outDir, { recursive: true });
    for (const name of present) if (!files.has(name)) rmSync(join(outDir, name));
    for (const [name, text] of files) writeFileSync(join(outDir, name), text);
    writeFileSync(mcpDoc, withToolTable(readFileSync(mcpDoc, 'utf8')));
    console.log(`docs/contracts/v${CONTRACT_MAJOR}: wrote ${files.size} files (contract ${CONTRACT_VERSION}).`);
  }
}
