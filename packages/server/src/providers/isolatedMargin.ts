import type { IsolatedBalancesResult, IsolatedMarginBalanceEntry, IsolatedMarginPairBalances } from '@profitmaker/types';
import { ContractError } from '../market/errors';
import { num } from '../market/normalize';
import { canonicalExchangeId } from '../services/exchangeIds';
import { bitgetUnified, kucoinUnified } from './ccxtTriggers';
import { marginVenueName } from './marginOrders';

/**
 * Isolated margin balances per trading pair (#468, #497).
 *
 * ccxt merges isolated pairs into top-level `free`/`used`/`total` maps on
 * Binance and overwrites currencies across pairs on Bitget, losing both pair
 * separation and the split between borrowed principal and unpaid interest.
 * Reading the exchange's per-pair payload from `raw.info` keeps every pair's
 * `free`, `used`, `total`, `borrowed` and `interest` separate.
 */

export const ISOLATED_MARGIN_EXCHANGES = ['binance', 'bitget', 'kucoin'] as const;
const SUPPORTED: ReadonlySet<string> = new Set(ISOLATED_MARGIN_EXCHANGES);

export interface IsolatedBalanceExchange {
  id?: unknown;
  name?: unknown;
  options?: Record<string, unknown>;
  markets?: Record<string, { id?: unknown; symbol?: unknown; spot?: unknown; margin?: unknown; contract?: unknown } | undefined>;
  loadMarkets?: () => Promise<unknown>;
  safeCurrencyCode?: (currencyId: unknown) => string | undefined;
  fetchBalance: (params?: Record<string, unknown>) => Promise<unknown>;
}

/** Whether `exchangeId` supports isolated margin balances and orders on ccxt. */
export function isIsolatedMarginExchange(exchangeId?: string): boolean {
  if (!exchangeId) return false;
  return SUPPORTED.has(canonicalExchangeId(exchangeId.trim().toLowerCase()));
}

function exchangeIdOf(ex?: IsolatedBalanceExchange, fallback?: string): string | undefined {
  for (const candidate of [ex?.id, fallback]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function currencyCodeOf(ex: IsolatedBalanceExchange, raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const safe = ex.safeCurrencyCode?.(trimmed);
  return typeof safe === 'string' && safe.trim() ? safe.trim() : trimmed;
}

function marketIdOf(ex: IsolatedBalanceExchange, symbol: string): string | undefined {
  const id = ex.markets?.[symbol]?.id;
  return typeof id === 'string' && id ? id : undefined;
}

function unifiedSymbolOf(ex: IsolatedBalanceExchange, rawSymbol: unknown): string | null {
  if (typeof rawSymbol !== 'string') return null;
  const trimmed = rawSymbol.trim();
  if (!trimmed) return null;
  const markets = ex.markets;
  if (markets) {
    const direct = markets[trimmed]?.symbol;
    if (typeof direct === 'string' && direct) return direct;
    let fallback: string | undefined;
    for (const m of Object.values(markets)) {
      if (!m || m.id !== trimmed || typeof m.symbol !== 'string') continue;
      if (m.margin === true || m.spot === true || m.contract !== true) return m.symbol;
      fallback ??= m.symbol;
    }
    if (fallback) return fallback;
  }
  if (!trimmed.includes('/') && trimmed.includes('-')) {
    const parts = trimmed.split('-');
    if (parts.length === 2 && parts[0] && parts[1]) return `${parts[0]}/${parts[1]}`;
  }
  return trimmed.includes('/') ? trimmed : null;
}

function buildEntry(
  currency: string,
  free: number | null,
  used: number | null,
  total: number | null,
  borrowed: number | null,
  interest: number | null,
): IsolatedMarginBalanceEntry | null {
  if (!currency) return null;
  const resolvedTotal = total ?? (free !== null && used !== null ? free + used : null);
  if ((free ?? 0) === 0 && (used ?? 0) === 0 && (resolvedTotal ?? 0) === 0 && (borrowed ?? 0) === 0 && (interest ?? 0) === 0) {
    return null;
  }
  return { currency, free, used, total: resolvedTotal, borrowed, interest };
}

function parseBinance(ex: IsolatedBalanceExchange, info: unknown, symbol?: string): IsolatedMarginPairBalances[] {
  const assets = asRecord(info)?.assets;
  if (!Array.isArray(assets)) return [];
  const pairs: IsolatedMarginPairBalances[] = [];
  for (const item of assets) {
    const row = asRecord(item);
    if (!row) continue;
    const sym = unifiedSymbolOf(ex, row.symbol);
    if (!sym || (symbol && sym !== symbol)) continue;
    const balances: IsolatedMarginBalanceEntry[] = [];
    for (const leg of [row.baseAsset, row.quoteAsset]) {
      const side = asRecord(leg);
      if (!side) continue;
      const entry = buildEntry(
        currencyCodeOf(ex, side.asset),
        num(side.free),
        num(side.locked),
        num(side.totalAsset),
        num(side.borrowed),
        num(side.interest),
      );
      if (entry) balances.push(entry);
    }
    if (balances.length > 0) {
      balances.sort((a, b) => a.currency.localeCompare(b.currency));
      pairs.push({ symbol: sym, balances });
    }
  }
  return pairs.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function parseBitget(ex: IsolatedBalanceExchange, info: unknown, symbol?: string): IsolatedMarginPairBalances[] {
  const rows = Array.isArray(info) ? info : Array.isArray(asRecord(info)?.data) ? (asRecord(info)!.data as unknown[]) : [];
  const bySymbol = new Map<string, IsolatedMarginBalanceEntry[]>();
  for (const item of rows) {
    const row = asRecord(item);
    if (!row) continue;
    const sym = unifiedSymbolOf(ex, row.symbol);
    if (!sym || (symbol && sym !== symbol)) continue;
    const entry = buildEntry(
      currencyCodeOf(ex, row.coin),
      num(row.available),
      num(row.frozen),
      num(row.totalAmount),
      num(row.borrow),
      num(row.interest),
    );
    if (!entry) continue;
    let list = bySymbol.get(sym);
    if (!list) {
      list = [];
      bySymbol.set(sym, list);
    }
    list.push(entry);
  }
  const pairs: IsolatedMarginPairBalances[] = [];
  for (const [sym, balances] of bySymbol) {
    balances.sort((a, b) => a.currency.localeCompare(b.currency));
    pairs.push({ symbol: sym, balances });
  }
  return pairs.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function parseKucoin(ex: IsolatedBalanceExchange, info: unknown, symbol?: string): IsolatedMarginPairBalances[] {
  const root = asRecord(info);
  const data = asRecord(root?.data) ?? root;
  if (!data) return [];

  const pairs: IsolatedMarginPairBalances[] = [];

  // Classic KuCoin: GET /api/v3/isolated/accounts -> data.assets[]
  if (Array.isArray(data.assets)) {
    for (const item of data.assets) {
      const row = asRecord(item);
      if (!row) continue;
      const sym = unifiedSymbolOf(ex, row.symbol);
      if (!sym || (symbol && sym !== symbol)) continue;
      const balances: IsolatedMarginBalanceEntry[] = [];
      for (const leg of [row.baseAsset, row.quoteAsset]) {
        const side = asRecord(leg);
        if (!side) continue;
        const entry = buildEntry(
          currencyCodeOf(ex, side.currency),
          num(side.available),
          num(side.hold),
          num(side.total),
          num(side.liabilityPrincipal),
          num(side.liabilityInterest),
        );
        if (entry) balances.push(entry);
      }
      if (balances.length > 0) {
        balances.sort((a, b) => a.currency.localeCompare(b.currency));
        pairs.push({ symbol: sym, balances });
      }
    }
    return pairs.sort((a, b) => a.symbol.localeCompare(b.symbol));
  }

  // Unified KuCoin (UTA): GET /api/ua/v2/account/balance?accountType=ISOLATED -> data.accounts[]
  if (Array.isArray(data.accounts)) {
    for (const item of data.accounts) {
      const acc = asRecord(item);
      if (!acc) continue;
      if (typeof acc.accountType === 'string' && acc.accountType.toUpperCase() !== 'ISOLATED') continue;
      const sym = unifiedSymbolOf(ex, acc.accountSubtype ?? acc.symbol);
      if (!sym || (symbol && sym !== symbol)) continue;
      const currencies = Array.isArray(acc.currencies) ? acc.currencies : [];
      const balances: IsolatedMarginBalanceEntry[] = [];
      for (const curItem of currencies) {
        const cur = asRecord(curItem);
        if (!cur) continue;
        const entry = buildEntry(
          currencyCodeOf(ex, cur.currency),
          num(cur.available),
          num(cur.hold),
          num(cur.balance ?? cur.total),
          num(cur.liability),
          num(cur.interest),
        );
        if (entry) balances.push(entry);
      }
      if (balances.length > 0) {
        balances.sort((a, b) => a.currency.localeCompare(b.currency));
        pairs.push({ symbol: sym, balances });
      }
    }
    return pairs.sort((a, b) => a.symbol.localeCompare(b.symbol));
  }

  return [];
}

/**
 * Reads isolated margin balances per pair on Binance, Bitget and KuCoin,
 * keeping each pair's `free`, `used`, `total`, `borrowed` and `interest`
 * separate. Refuses unsupported exchanges and Bitget UTA with NOT_SUPPORTED.
 */
export async function readIsolatedBalances(
  ex: IsolatedBalanceExchange,
  fallbackExchangeId: string | undefined,
  symbol?: string,
): Promise<IsolatedBalancesResult> {
  const who = marginVenueName(ex, fallbackExchangeId);
  const id = exchangeIdOf(ex, fallbackExchangeId);
  const canonical = id ? canonicalExchangeId(id.trim().toLowerCase()) : '';
  if (!SUPPORTED.has(canonical)) {
    throw ContractError.of('NOT_SUPPORTED', `${who} does not support isolated margin balances.`);
  }

  if ((!ex.markets || Object.keys(ex.markets).length === 0) && typeof ex.loadMarkets === 'function') {
    await ex.loadMarkets();
  }

  if (canonical === 'bitget') {
    if (await bitgetUnified(ex)) {
      throw ContractError.of('NOT_SUPPORTED', 'Bitget unified accounts do not support isolated margin.');
    }
    const marketId = symbol ? marketIdOf(ex, symbol) : undefined;
    if (symbol && !marketId) {
      throw ContractError.of('BAD_SYMBOL', `${who} does not list ${symbol}.`);
    }
    const raw = asRecord(
      await ex.fetchBalance({
        type: 'margin',
        marginMode: 'isolated',
        ...(marketId ? { symbol: marketId } : {}),
      }),
    );
    const ts = num(raw?.timestamp);
    return {
      ...(ts !== null && ts >= 0 ? { timestamp: ts } : {}),
      pairs: parseBitget(ex, raw?.info, symbol),
    };
  }

  if (canonical === 'binance') {
    if (symbol && ex.markets && Object.keys(ex.markets).length > 0 && !marketIdOf(ex, symbol)) {
      throw ContractError.of('BAD_SYMBOL', `${who} does not list ${symbol}.`);
    }
    const raw = asRecord(
      await ex.fetchBalance({
        type: 'margin',
        marginMode: 'isolated',
        ...(symbol ? { symbols: [symbol] } : {}),
      }),
    );
    const ts = num(raw?.timestamp);
    return {
      ...(ts !== null && ts >= 0 ? { timestamp: ts } : {}),
      pairs: parseBinance(ex, raw?.info, symbol),
    };
  }

  // KuCoin (classic & UTA): do not forward `symbol` to fetchBalance, as ccxt puts it raw on the query string.
  await kucoinUnified(ex);
  const raw = asRecord(await ex.fetchBalance({ type: 'margin', marginMode: 'isolated' }));
  const ts = num(raw?.timestamp);
  return {
    ...(ts !== null && ts >= 0 ? { timestamp: ts } : {}),
    pairs: parseKucoin(ex, raw?.info, symbol),
  };
}
