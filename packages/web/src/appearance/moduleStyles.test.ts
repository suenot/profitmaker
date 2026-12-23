import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const variables = (text: string) => new Set([...text.matchAll(/var\((--[a-z-]+)/g)].map((m) => m[1]!));

/** The variables docs/theming.md promises to widgets: the second column of its table. */
const documented = new Set(
  read('docs/theming.md')
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => [...(line.split('|')[2] ?? '').matchAll(/`(--[a-z-]+)`/g)].map((m) => m[1]!)),
);

/** Stylesheets of the modules in this repository: a module cannot see the client's Tailwind names. */
const sheets = [...readdirSync(resolve(root, 'modules')).map((name) => `modules/${name}`), 'templates/module-template']
  .map((dir) => `${dir}/src/frontend/style.css`)
  .filter((path) => existsSync(resolve(root, path)));

describe('the CSS variables of module widgets', () => {
  it('the client maps every documented variable', () => {
    const used = variables(read('packages/web/src/styles.css'));
    expect(documented.size).toBeGreaterThan(10);
    expect([...documented].filter((name) => !used.has(name))).toEqual([]);
  });

  it.each(sheets)('%s uses documented variables only', (path) => {
    expect([...variables(read(path))].filter((name) => !documented.has(name))).toEqual([]);
  });
});
