import type { ExchangeAccount, Group, Market } from '@profitmaker/types/contract';

/**
 * The instrument picker of a widget header: every symbol of the user's account
 * exchanges, of the group's exchange and of the public exchanges a query
 * names, searched by account, exchange, market and pair.
 */

/** Account of an instrument from public data: shown, never stored or used to trade. */
export const PUBLIC_ACCOUNT = '-';
export const MARKETS: readonly Market[] = ['spot', 'margin', 'futures'];
/** Rows the picker draws at most. */
export const MAX_ROWS = 200;

export interface Instrument {
  account: string;
  accountLabel: string;
  sandbox?: boolean;
  exchange: string;
  market: Market;
  pair: string;
}

export type MarketCatalog = Partial<Record<Market, readonly string[]>>;

export const instrumentKey = (i: Pick<Instrument, 'account' | 'exchange' | 'market' | 'pair'>): string => [i.account, i.exchange, i.market, i.pair].join('|');
const sameInstrument = (a: Instrument, b: Instrument) => instrumentKey(a) === instrumentKey(b);
const unique = (values: readonly string[]) => [...new Set(values.filter(Boolean))];
const words = (query: string) => query.toLowerCase().trim().split(/\s+/).filter((w) => w.length > 0);

/** The name an account goes by: its label, else its exchange. */
export const accountLabel = (a: Pick<ExchangeAccount, 'label' | 'exchange'>): string => a.label || a.exchange;

/**
 * The exchanges whose symbols the picker needs: the accounts' exchanges, the
 * group's exchange, Binance (or the first exchange) for a user without
 * accounts, and the public exchanges a word of the query (2+ letters) names.
 */
export function exchangesToLoad(opts: { accounts: readonly ExchangeAccount[]; exchanges: readonly string[]; groupExchange: string | null | undefined; query: string }): string[] {
  const connected = unique(opts.accounts.map((a) => a.exchange));
  const fallback = connected.length ? '' : opts.groupExchange || (opts.exchanges.includes('binance') ? 'binance' : (opts.exchanges[0] ?? ''));
  const queryWords = words(opts.query).filter((w) => w.length >= 2);
  const named = queryWords.length
    ? opts.exchanges.filter((id) => !connected.includes(id) && queryWords.some((w) => id.toLowerCase().includes(w) || w.includes(id.toLowerCase())))
    : [];
  return unique([...connected, opts.groupExchange ?? '', fallback, ...named]);
}

/** Instruments of the loaded catalogs: each account's exchange under that account, other exchanges as public data. */
export function buildInstruments(accounts: readonly ExchangeAccount[], catalogs: Readonly<Record<string, MarketCatalog>>): Instrument[] {
  const out: Instrument[] = [];
  const add = (exchange: string, account: string, label: string, sandbox?: boolean) => {
    const catalog = catalogs[exchange];
    if (!catalog) return;
    for (const market of MARKETS) for (const pair of catalog[market] ?? []) out.push({ account, accountLabel: label, ...(sandbox ? { sandbox: true } : {}), exchange, market, pair });
  };
  for (const a of accounts) add(a.exchange, a.id, accountLabel(a), a.sandbox);
  const connected = new Set(accounts.map((a) => a.exchange));
  for (const exchange of Object.keys(catalogs)) if (!connected.has(exchange)) add(exchange, PUBLIC_ACCOUNT, PUBLIC_ACCOUNT);
  return out;
}

/**
 * The rows for a query: every word must match the account name, exchange,
 * market or pair; the current selection goes first when it matches; at most
 * MAX_ROWS rows, with the count of all matches.
 */
export function searchInstruments(all: readonly Instrument[], query: string, current: Instrument | null): { rows: Instrument[]; total: number } {
  const ws = words(query);
  const matches = ws.length
    ? all.filter((i) =>
        ws.every(
          (w) =>
            i.accountLabel.toLowerCase().includes(w) ||
            (i.sandbox === true && 'sandbox'.includes(w)) ||
            i.exchange.toLowerCase().includes(w) ||
            i.market.toLowerCase().includes(w) ||
            i.pair.toLowerCase().includes(w),
        ),
      )
    : [...all];
  const at = current ? matches.findIndex((i) => sameInstrument(i, current)) : -1;
  const ordered = at > 0 ? [matches[at]!, ...matches.slice(0, at), ...matches.slice(at + 1)] : matches;
  return { rows: ordered.slice(0, MAX_ROWS), total: matches.length };
}

/** The group's instrument, when it has an exchange, a market and a pair. */
export function groupInstrument(g: Group | undefined, accounts: readonly ExchangeAccount[]): Instrument | null {
  if (!g || !g.exchange || !g.market || !g.trading_pair) return null;
  const account = g.account || PUBLIC_ACCOUNT;
  const known = accounts.find((a) => a.id === account);
  return {
    account,
    accountLabel: known ? accountLabel(known) : account,
    ...(known?.sandbox ? { sandbox: true } : {}),
    exchange: g.exchange,
    market: g.market as Market,
    pair: g.trading_pair,
  };
}

/** The group fields an instrument (or a cleared choice) writes. */
export function instrumentPatch(i: Instrument | null): { account: string | null; exchange: string | null; market: Market | null; trading_pair: string | null } {
  if (!i) return { account: null, exchange: null, market: null, trading_pair: null };
  return { account: i.account === PUBLIC_ACCOUNT ? null : i.account, exchange: i.exchange, market: i.market, trading_pair: i.pair };
}

/** How the group menu names an account: its name, else the id (an account this sign-in does not know). */
export function accountName(id: string, accounts: readonly ExchangeAccount[]): string {
  const known = accounts.find((a) => a.id === id);
  return known ? accountLabel(known) : id;
}
