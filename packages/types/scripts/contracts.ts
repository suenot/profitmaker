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
import { CONTRACT_MAJOR, CONTRACT_VERSION } from '../src/contract';

const outDir = resolve(import.meta.dir, `../../../docs/contracts/v${CONTRACT_MAJOR}`);
const check = process.argv.includes('--check');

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
  files.set(
    'index.json',
    `${JSON.stringify({ contract_version: CONTRACT_VERSION, schemas: ids.map((id) => `${id}.schema.json`) }, null, 2)}\n`,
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
    if (problems.length > 0) {
      console.error(`docs/contracts/v${CONTRACT_MAJOR} is out of date. Run bun run contracts:build.\n  ${problems.join('\n  ')}`);
      process.exit(1);
    }
    console.log(`docs/contracts/v${CONTRACT_MAJOR}: ${files.size} files match the schemas (contract ${CONTRACT_VERSION}).`);
  } else {
    mkdirSync(outDir, { recursive: true });
    for (const name of present) if (!files.has(name)) rmSync(join(outDir, name));
    for (const [name, text] of files) writeFileSync(join(outDir, name), text);
    console.log(`docs/contracts/v${CONTRACT_MAJOR}: wrote ${files.size} files (contract ${CONTRACT_VERSION}).`);
  }
}
