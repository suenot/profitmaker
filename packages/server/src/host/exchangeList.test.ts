import { resolve } from 'node:path';
import ccxt, { type Exchange } from 'ccxt';
import { expect, it } from 'vitest';
import { unsupportedCredentials } from '../keys/passphrase';
import { listTransferAccounts } from '../providers/transfers';

/** What the Rust server asks ccxt for on every exchange, also on those where its own library trades. */
const abilitiesOf = (exchange: Exchange) => [
  ...(exchange.has.fetchLedger ? ['ledger'] : []),
  // 'emulated' reads them from the positions, and the library does that itself.
  ...(exchange.has.fetchLeverages === true || exchange.has.fetchLeverage === true ? ['leverages'] : []),
  ...(listTransferAccounts(exchange).supported ? ['transfers'] : []),
];

/**
 * The Rust server says which exchanges there are, what they cannot do, and which required credentials it cannot
 * store, without starting Bun. So it carries this list of ccxt with it. After an update of ccxt:
 * `bun run exchanges:list` in packages/server.
 */
it('server-rs/ccxt-exchanges.json says what the installed ccxt can do', async () => {
  const constructors = ccxt as unknown as Record<string, new () => Exchange>;
  const lines = [...ccxt.exchanges].sort().map((id) => {
    const missing = unsupportedCredentials(id);
    const entry = { abilities: abilitiesOf(new constructors[id]()), ...(missing.length ? { unsupportedCredentials: missing } : {}) };
    return `  ${JSON.stringify(id)}: ${JSON.stringify(entry)}`;
  });
  const list = `{\n${lines.join(',\n')}\n}\n`;
  await expect(list).toMatchFileSnapshot(resolve(import.meta.dirname, '../../../../server-rs/ccxt-exchanges.json'));
});
