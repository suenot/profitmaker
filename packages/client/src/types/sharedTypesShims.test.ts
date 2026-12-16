import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// These client files once held their own copies of the shared contracts and
// drifted from them (#103). They must stay pure re-exports of @profitmaker/types.
const SHIMS = ['dataProviders', 'orders', 'deals', 'chart', 'dashboard', 'groups'];

const code = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./${name}.ts`, import.meta.url)), 'utf8')
    .split('\n')
    .filter(line => line.trim() && !line.trim().startsWith('//'))
    .join('\n');

describe('client type files are shims of @profitmaker/types (#103)', () => {
  it.each(SHIMS)('%s.ts only re-exports the shared package', name => {
    expect(code(name)).toBe("export * from '@profitmaker/types';");
  });
});
