import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ccxt from 'ccxt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import { needsPassphrase, needsSubAccount, unsupportedCredentials } from './passphrase';
import { createAccount, setKeySourcesForTests } from './registry';
import type { KeyOwner, KeySource } from './types';

const EXPECTED_UNSUPPORTED: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['aster', ['privateKey']],
  ['coinmate', ['uid']],
  ['cryptomus', ['uid']],
  ['derive', ['privateKey', 'walletAddress']],
  ['extended', ['privateKey']],
  ['grvt', ['privateKey']],
  ['hibachi', ['accountId', 'privateKey']],
  ['hyperliquid', ['privateKey', 'walletAddress']],
  ['kalshi', ['privateKey']],
  ['lighter', ['privateKey']],
  ['modetrade', ['accountId']],
  ['nado', ['privateKey', 'walletAddress']],
  ['ndax', ['login', 'uid']],
  ['pacifica', ['privateKey']],
  ['paradex', ['privateKey', 'walletAddress']],
  ['polymarket', ['privateKey']],
  ['revolutx', ['privateKey']],
  ['woofipro', ['accountId']],
];

function webUnsupportedEntries(): [string, string[]][] {
  const source = readFileSync(resolve(import.meta.dirname, '../../../web/src/shell/accounts/fields.tsx'), 'utf8');
  const block = /const UNSUPPORTED_CREDENTIALS:[^=]+=\s*new Map\(\[([\s\S]*?)\]\);/.exec(source)?.[1];
  expect(block, 'UNSUPPORTED_CREDENTIALS map not found in fields.tsx').toBeTruthy();
  const entries: [string, string[]][] = [];
  for (const match of block!.matchAll(/\['([^']+)',\s*\[([^\]]*)\]\]/g)) {
    const fields = [...match[2]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    entries.push([match[1]!, fields]);
  }
  return entries;
}

const owner: KeyOwner = { kind: 'local', userId: 'u1' };

afterEach(() => {
  setKeySourcesForTests();
});

describe('unsupportedCredentials', () => {
  it('lists every ccxt exchange that needs credentials beyond apiKey, secret and password', () => {
    const actual = [...ccxt.exchanges]
      .sort()
      .map((id) => [id, unsupportedCredentials(id)] as const)
      .filter(([, fields]) => fields.length > 0);
    expect(actual).toEqual(EXPECTED_UNSUPPORTED);
  });

  it('keeps the web account form list in sync with ccxt', () => {
    expect(webUnsupportedEntries()).toEqual(EXPECTED_UNSUPPORTED);
  });

  it('normalizes case and whitespace', () => {
    expect(unsupportedCredentials(' Hyperliquid ')).toEqual(['privateKey', 'walletAddress']);
    expect(unsupportedCredentials('ASTER')).toEqual(['privateKey']);
  });

  it('returns empty for supported exchanges, legacy aliases, unknown ids and prototype names', () => {
    for (const id of [
      'binance',
      'bybit',
      'okx',
      'bitget',
      'kucoin',
      'kucoinfutures',
      'gate',
      'mexc',
      'htx',
      'kraken',
      'coinbase',
      'cex',
      'bingx',
      'bitmart',
      'coinbaseadvanced',
      'gateio',
      'huobi',
      'demo',
      'custom-module',
      'not an exchange',
      'constructor',
      '__proto__',
      'toString',
      'LEAK-key LEAK-secret',
    ]) {
      expect(unsupportedCredentials(id), id).toEqual([]);
    }
  });

  it('keeps needsPassphrase and needsSubAccount behavior', () => {
    expect(needsPassphrase('okx')).toBe(true);
    expect(needsPassphrase(' OKX ')).toBe(true);
    expect(needsPassphrase('bitget')).toBe(true);
    expect(needsPassphrase('kucoin')).toBe(true);
    expect(needsPassphrase('kucoinfutures')).toBe(true);
    expect(needsPassphrase('binance')).toBe(false);
    expect(needsPassphrase('constructor')).toBe(false);
    expect(needsSubAccount('cex')).toBe(true);
    expect(needsSubAccount(' CEX ')).toBe(true);
    expect(needsSubAccount('binance')).toBe(false);
  });
});

describe('createAccount exchange support guard', () => {
  const fakeSource = () => {
    const create = vi.fn(async (_owner: KeyOwner, input: { exchange: string; label: string | null; readOnly: boolean }): Promise<ExchangeAccount> => ({
      id: 'fake:1',
      exchange: input.exchange,
      label: input.label,
      read_only: input.readOnly,
      access_level: null,
      shared: false,
    }));
    const source: KeySource = {
      id: 'db',
      label: 'Fake DB',
      accepts: () => true,
      writable: () => true,
      list: async () => [],
      resolve: async () => {
        throw new Error('unused');
      },
      create,
    };
    return { source, create };
  };

  it('refuses unsupported exchanges with NOT_SUPPORTED before calling source.create', async () => {
    const { source, create } = fakeSource();
    setKeySourcesForTests([source]);
    await expect(
      createAccount(owner, 'db', { exchange: ' Hyperliquid ', label: 'HL', apiKey: 'k', secret: 's', readOnly: false }),
    ).rejects.toMatchObject({
      code: 'NOT_SUPPORTED',
      message: 'hyperliquid accounts are not supported yet (requires privateKey, walletAddress).',
    });
    await expect(
      createAccount(owner, 'db', { exchange: 'ndax', label: null, apiKey: 'k', secret: 's', readOnly: false }),
    ).rejects.toMatchObject({
      code: 'NOT_SUPPORTED',
      message: 'ndax accounts are not supported yet (requires login, uid).',
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('still allows supported exchanges and forwards unknown ids to source validation', async () => {
    const { source, create } = fakeSource();
    setKeySourcesForTests([source]);
    await createAccount(owner, 'db', { exchange: 'binance', label: null, apiKey: 'k', secret: 's', readOnly: false });
    await createAccount(owner, 'db', { exchange: 'okx', label: null, apiKey: 'k', secret: 's', password: 'p', readOnly: false });
    await createAccount(owner, 'db', { exchange: 'cex', label: null, apiKey: 'k', secret: 's', subAccount: 'sub1', readOnly: false });
    await createAccount(owner, 'db', { exchange: 'coinbaseadvanced', label: null, apiKey: 'k', secret: 's', readOnly: false });
    await createAccount(owner, 'db', { exchange: 'custom-module', label: null, apiKey: 'k', secret: 's', readOnly: false });
    expect(create).toHaveBeenCalledTimes(5);
  });
});
