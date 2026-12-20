import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { ExchangeAccount, ProviderInfo } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import Exchanges from './diagnostics/Exchanges';
import { accountFor, exchangeMarkets, filterPairs, marketNote, pairNote, providerExchanges } from './diagnostics/lists';
import Markets from './diagnostics/Markets';
import Pairs from './diagnostics/Pairs';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const health = { status: 'ok', consecutive_failures: 0, last_ok_ts_us: null, last_error: null, last_error_ts_us: null, retry_at_ts_us: null } as const;
const provider = (id: string, exchanges: '*' | string[], markets: ('spot' | 'margin' | 'futures')[], priority = 0): ProviderInfo => ({
  id,
  display_name: id.toUpperCase(),
  kind: 'builtin',
  priority,
  capabilities: { exchanges, markets, data: {}, trading: false },
  health,
});
const PROVIDERS = [provider('ccxt', '*', ['spot', 'futures']), provider('moex', ['moex'], ['spot'], 1), provider('margin', ['bybit'], ['margin'], 2)];
const SERVER_EXCHANGES = ['binance', 'bybit', 'okx'];

function fakeBus(opts: { accounts?: ExchangeAccount[]; symbols?: (exchange: string, market: string) => Promise<string[]>; failOnce?: string[] } = {}) {
  const update = vi.fn();
  const failing = new Set(opts.failOnce ?? []);
  const query = vi.fn(async (name: string, input: Record<string, string>) => {
    if (failing.delete(name)) throw new Error('the server cannot be reached');
    if (name === 'providers.list') return { providers: PROVIDERS };
    if (name === 'market.exchanges') return { exchanges: SERVER_EXCHANGES };
    if (name === 'market.symbols') return { exchange: input.exchange, market: input.market, symbols: await (opts.symbols ?? (async () => ['BTC/USDT', 'ETH/USDT', 'ETH/BTC']))(input.exchange!, input.market!) };
    throw new Error('unexpected ' + name);
  });
  const bus = { query, accounts: () => opts.accounts ?? [], groups: { update } } as unknown as Partial<Bus>;
  return { bus, query, update };
}

async function settle() {
  for (let i = 0; i < 3; i++) {
    flush();
    await tick();
  }
  flush();
}

const rows = (label: string) => [...screen.getByRole('listbox', { name: label }).querySelectorAll('[role=option]')].map((o) => o.textContent);

describe('diagnostics lists', () => {
  it('takes the server list for a provider of any exchange', () => {
    expect(providerExchanges(PROVIDERS[0]!, SERVER_EXCHANGES)).toEqual(SERVER_EXCHANGES);
    expect(providerExchanges(provider('x', ['okx', 'binance'], ['spot']), SERVER_EXCHANGES)).toEqual(['binance', 'okx']);
  });

  it('lists the markets of every provider serving an exchange, in market order', () => {
    expect(exchangeMarkets(PROVIDERS, 'bybit')).toEqual(['spot', 'margin', 'futures']);
    expect(exchangeMarkets(PROVIDERS, 'moex')).toEqual(['spot', 'futures']);
    expect(exchangeMarkets([PROVIDERS[1]!], 'binance')).toEqual([]);
  });

  it('keeps an account only on its own exchange', () => {
    const accounts = [{ id: 'a1', exchange: 'binance', label: 'Main' }, { id: 'a2', exchange: 'bybit', label: 'Alt' }] as ExchangeAccount[];
    expect(accountFor('binance', null, accounts[0]!, accounts)).toEqual({ account: 'a1' });
    expect(accountFor('bybit', null, accounts[0]!, accounts)).toEqual({});
    expect(accountFor('bybit', 'a1', accounts[0]!, accounts)).toEqual({ account: null });
    expect(accountFor('bybit', 'a2', null, accounts)).toEqual({});
    expect(accountFor('bybit', 'unknown', null, accounts)).toEqual({});
  });

  it('filters pairs and describes rows', () => {
    expect(filterPairs(['BTC/USDT', 'ETH/USDT', 'ETH/BTC'], ' eth')).toEqual(['ETH/USDT', 'ETH/BTC']);
    expect(filterPairs(['BTC/USDT'], '')).toEqual(['BTC/USDT']);
    expect(pairNote('ETH/BTC')).toBe('ETH to BTC');
    expect(pairNote('XYZ')).toBe('Trading pair');
    expect(marketNote('futures')).toBe('Futures contracts');
    expect(marketNote('weird')).toBe('Market type');
  });
});

describe('Exchanges diagnostic', () => {
  it('lists what the first provider serves and writes a picked exchange into the group', async () => {
    const f = fakeBus();
    const { env } = envFor('exchanges', {}, fakeData().data, { bus: f.bus });
    render(() => <Exchanges {...env} />);
    await settle();
    expect(screen.getByText('3 exchanges')).toBeTruthy();
    expect(rows('Available exchanges')).toEqual(['binance#1', 'bybit#2', 'okx#3']);
    expect(screen.getByRole('option', { name: /binance/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.body.textContent).toContain('Scope: All exchanges');
    fireEvent.click(screen.getByRole('option', { name: /bybit/ }));
    expect(f.update).toHaveBeenCalledWith('gT', { exchange: 'bybit' });
  });

  it("switches to another provider's own exchanges", async () => {
    const f = fakeBus();
    const { env } = envFor('exchanges', {}, fakeData().data, { bus: f.bus });
    render(() => <Exchanges {...env} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Select Provider' }));
    flush();
    fireEvent.click(screen.getByText('MOEX'));
    await settle();
    expect(rows('Available exchanges')).toEqual(['moex#1']);
    expect(document.body.textContent).toContain('Scope: 1 specific exchanges');
  });
});

describe('Exchanges diagnostic, failures', () => {
  it('retries the provider list when it failed', async () => {
    const f = fakeBus({ failOnce: ['providers.list'] });
    const { env } = envFor('exchanges', {}, fakeData().data, { bus: f.bus });
    render(() => <Exchanges {...env} />);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Could not load providers');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(rows('Available exchanges')).toEqual(['binance#1', 'bybit#2', 'okx#3']);
  });
});

describe('Markets diagnostic', () => {
  it('says when the exchange list failed and retries it', async () => {
    const f = fakeBus({ failOnce: ['market.exchanges'] });
    const { env } = envFor('markets', {}, fakeData().data, { bus: f.bus });
    render(() => <Markets {...env} />);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Could not load exchanges');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select Exchange' }));
    flush();
    expect(screen.getByText('okx')).toBeTruthy();
  });

  it('clears an account of another exchange from the group', async () => {
    const f = fakeBus({ accounts: [{ id: 'a1', exchange: 'bybit', label: 'Main' } as ExchangeAccount, { id: 'a2', exchange: 'binance', label: 'Alt' } as ExchangeAccount] });
    const { env } = envFor('markets', {}, fakeData().data, { bus: f.bus });
    const g = env.group()!;
    env.group = () => ({ ...g, account: 'a2' });
    render(() => <Markets {...env} />);
    await settle();
    fireEvent.click(screen.getByRole('option', { name: /futures/ }));
    expect(f.update).toHaveBeenCalledWith('gT', { market: 'futures', exchange: 'bybit', account: null });
  });

  it("takes the first account's exchange and writes a picked market with it", async () => {
    const f = fakeBus({ accounts: [{ id: 'a1', exchange: 'bybit', label: 'Main' } as ExchangeAccount] });
    const { env } = envFor('markets', {}, fakeData().data, { bus: f.bus });
    render(() => <Markets {...env} />);
    await settle();
    expect(rows('Available markets')).toEqual(['spotSpot trading#1', 'marginMargin trading#2', 'futuresFutures contracts#3']);
    expect(document.body.textContent).toContain('Account Exchange: bybit');
    fireEvent.click(screen.getByRole('option', { name: /margin/ }));
    expect(f.update).toHaveBeenCalledWith('gT', { market: 'margin', exchange: 'bybit' });
  });

  it('asks for an exchange without accounts', async () => {
    const f = fakeBus();
    const { env } = envFor('markets', {}, fakeData().data, { bus: f.bus });
    render(() => <Markets {...env} />);
    await settle();
    expect(screen.getByText('Please select an exchange to view markets')).toBeTruthy();
  });
});

describe('Pairs diagnostic', () => {
  it('moves to an offered market when an account brings another exchange, and writes no foreign account', async () => {
    const accounts = [{ id: 'a1', exchange: 'bybit', label: 'Main' }, { id: 'a2', exchange: 'binance', label: 'Alt' }] as ExchangeAccount[];
    const f = fakeBus({ accounts });
    const { env } = envFor('pairs', {}, fakeData().data, { bus: f.bus });
    render(() => <Pairs {...env} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Select Market' }));
    flush();
    fireEvent.click(screen.getByText('margin'));
    await settle();
    expect(f.query).toHaveBeenCalledWith('market.symbols', { exchange: 'bybit', market: 'margin' });
    fireEvent.click(screen.getByRole('button', { name: 'Select Account (Optional)' }));
    flush();
    fireEvent.click(screen.getByText('Alt'));
    await settle();
    expect(screen.getByRole('button', { name: 'Select Market' }).textContent).toContain('spot');
    expect(f.query).toHaveBeenLastCalledWith('market.symbols', { exchange: 'binance', market: 'spot' });
    // The Alt account trades on binance; picking bybit by hand keeps it off the group.
    fireEvent.click(screen.getByRole('button', { name: 'Select Exchange' }));
    flush();
    fireEvent.click(screen.getByText('bybit'));
    await settle();
    fireEvent.click(screen.getByRole('option', { name: /ETH\/BTC/ }));
    expect(f.update).toHaveBeenLastCalledWith('gT', { exchange: 'bybit', market: 'spot', trading_pair: 'ETH/BTC' });
  });

  it('loads the pairs of the first market, filters them and writes the whole instrument', async () => {
    const f = fakeBus();
    const { env } = envFor('pairs', {}, fakeData().data, { bus: f.bus });
    render(() => <Pairs {...env} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Select Exchange' }));
    flush();
    fireEvent.click(screen.getByText('binance'));
    await settle();
    expect(f.query).toHaveBeenCalledWith('market.symbols', { exchange: 'binance', market: 'spot' });
    expect(rows('Trading pairs')).toEqual(['BTC/USDTBTC to USDT#1', 'ETH/USDTETH to USDT#2', 'ETH/BTCETH to BTC#3']);
    expect(screen.getByRole('option', { name: /BTC\/USDT/ }).getAttribute('aria-selected')).toBe('true');
    const search = screen.getByLabelText('Search Pairs') as HTMLInputElement;
    search.value = 'eth';
    fireEvent.input(search);
    await settle();
    expect(screen.getByText('2 of 3 pairs')).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: /ETH\/BTC/ }));
    expect(f.update).toHaveBeenCalledWith('gT', { exchange: 'binance', market: 'spot', trading_pair: 'ETH/BTC' });
  });

  it('keeps the pairs of the market picked last when an older answer comes late', async () => {
    let releaseSpot: (v: string[]) => void = () => {};
    const f = fakeBus({
      accounts: [{ id: 'a1', exchange: 'binance', label: 'Main' } as ExchangeAccount],
      symbols: (_ex, market) => (market === 'spot' ? new Promise<string[]>((r) => (releaseSpot = r)) : Promise.resolve(['BTC/USDT:USDT'])),
    });
    const { env } = envFor('pairs', {}, fakeData().data, { bus: f.bus });
    render(() => <Pairs {...env} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Select Market' }));
    flush();
    fireEvent.click(screen.getByText('futures'));
    await settle();
    releaseSpot(['BTC/USDT', 'ETH/USDT']);
    await settle();
    expect(rows('Trading pairs')).toEqual(['BTC/USDT:USDTBTC to USDT:USDT#1']);
    fireEvent.click(screen.getByRole('option', { name: /BTC\/USDT:USDT/ }));
    expect(f.update).toHaveBeenCalledWith('gT', { exchange: 'binance', market: 'futures', trading_pair: 'BTC/USDT:USDT', account: 'a1' });
  });
});
