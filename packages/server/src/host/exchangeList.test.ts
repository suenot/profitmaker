import { resolve } from 'node:path';
import ccxt from 'ccxt';
import { expect, it } from 'vitest';

/**
 * The Rust server says which exchanges there are without starting Bun, so it carries the list of ccxt with it.
 * After an update of ccxt: `bun run exchanges:list` in packages/server.
 */
it('server-rs/ccxt-exchanges.json names the exchanges of the installed ccxt', async () => {
  const list = `${JSON.stringify([...ccxt.exchanges].sort(), null, 2)}\n`;
  await expect(list).toMatchFileSnapshot(resolve(import.meta.dirname, '../../../../server-rs/ccxt-exchanges.json'));
});
