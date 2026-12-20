import { asTsUs, type ExchangeAccount, type Market, type Timeframe } from '@profitmaker/types/contract';
import { withCentralAccount } from '../providers/centralAccount';
import { getSsoContextFromRequest } from '../middleware/requireUser';
import { AuthAccountsError, fetchCredentials, proxyMeExchanges } from '../services/authAccounts';
import { ContractError } from './errors';
import { marketRegistry } from './index';
import type { AccountRequest } from './provider';

/**
 * Market and account reads of API v2, shared by the HTTP routes
 * (routes/v2.ts) and the commands (commands/handlers.ts). Inputs are already
 * validated; answers name the provider that served them.
 */

interface MarketScope {
  exchange: string;
  market: Market;
  provider?: string;
}
interface InstrumentScope extends MarketScope {
  symbol: string;
}

const notFoundIfNull = <T>(value: T | null, what: string): T => {
  if (value === null) throw ContractError.of('NOT_FOUND', what);
  return value;
};
const since = (us: number | undefined) => (us === undefined ? undefined : asTsUs(us));

export const marketQueries = {
  async exchanges(): Promise<{ value: { exchanges: string[] }; provider?: string }> {
    const lists = await Promise.allSettled(marketRegistry.providers().map((p) => p.exchanges()));
    const all = new Set<string>();
    for (const r of lists) if (r.status === 'fulfilled') for (const id of r.value) all.add(id);
    return { value: { exchanges: [...all].sort() } };
  },

  async symbols(q: MarketScope) {
    const r = await marketRegistry.call(q, (p) => p.symbols(q.exchange, q.market));
    return { value: { exchange: q.exchange, market: q.market, symbols: r.value }, provider: r.provider };
  },

  async info(q: InstrumentScope) {
    const r = await marketRegistry.call(q, (p) => p.marketInfo(q));
    return { value: notFoundIfNull(r.value, `${q.exchange} does not list ${q.symbol}`), provider: r.provider };
  },

  ticker: (q: InstrumentScope) => marketRegistry.call({ ...q, dataType: 'ticker' }, (p) => p.ticker(q)),

  orderbook: (q: InstrumentScope & { limit?: number }) => marketRegistry.call({ ...q, dataType: 'orderbook' }, (p) => p.orderBook(q)),

  trades: (q: InstrumentScope & { since_us?: number; limit?: number }) =>
    marketRegistry.call({ ...q, dataType: 'trades' }, (p) => p.trades({ ...q, since_us: since(q.since_us) })),

  candles: (q: InstrumentScope & { timeframe: Timeframe; since_us?: number; limit?: number }) =>
    marketRegistry.call({ ...q, dataType: 'candles' }, (p) => p.candles({ ...q, since_us: since(q.since_us) })),

  async futuresStats(q: InstrumentScope) {
    const r = await marketRegistry.call({ ...q, dataType: 'futures_stats' }, async (p) => {
      if (!p.futuresStats) throw ContractError.of('NOT_SUPPORTED', `provider ${p.id} has no futures stats`);
      return p.futuresStats(q);
    });
    return { value: notFoundIfNull(r.value, `${q.exchange} has no derivatives market for ${q.symbol}`), provider: r.provider };
  },
};

interface AccountScope {
  account_id: string;
  exchange: string;
  market?: Market;
  provider?: string;
}

/** The keys of a central account, resolved for the caller's SSO identity (read access). */
async function accountRequest(request: Request, q: AccountScope): Promise<AccountRequest> {
  const ctx = await getSsoContextFromRequest(request);
  if (!ctx) throw ContractError.of('UNAUTHORIZED', 'account data needs an SSO sign-in');
  try {
    const creds = await fetchCredentials({ ssoUserId: ctx.ssoUserId, credentialId: q.account_id, want: 'read' });
    const config = withCentralAccount(
      { exchangeId: q.exchange, marketType: q.market, apiKey: creds.apiKey, secret: creds.secret, password: creds.password },
      q.account_id,
    );
    return { exchange: q.exchange, ...(q.market ? { market: q.market } : {}), accountId: q.account_id, config };
  } catch (error) {
    if (error instanceof AuthAccountsError) {
      const code = error.status === 401 ? 'UNAUTHORIZED' : error.status === 403 ? 'FORBIDDEN' : error.status === 404 ? 'NOT_FOUND' : 'UPSTREAM_UNAVAILABLE';
      throw ContractError.of(code, error.message);
    }
    throw ContractError.of('UPSTREAM_UNAVAILABLE', 'failed to resolve account credentials');
  }
}

const scope = (q: AccountScope, dataType: 'balances' | 'orders' | 'positions' | 'my_trades', fallback: Market) => ({
  exchange: q.exchange,
  market: q.market ?? fallback,
  dataType,
  provider: q.provider,
});

/** One row of auth's /api/v1/me/exchanges as a contract account (metadata only); null without an id or exchange. */
export function toExchangeAccount(v: unknown): ExchangeAccount | null {
  const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const id = typeof r.id === 'string' && r.id ? r.id : null;
  const exchange = typeof r.exchange === 'string' && r.exchange ? r.exchange : null;
  if (!id || !exchange) return null;
  return {
    id,
    exchange,
    label: typeof r.label === 'string' && r.label.trim() ? r.label : null,
    read_only: r.read_only === true,
    access_level: r.access_level === 'read' || r.access_level === 'trade' ? r.access_level : null,
    shared: r.shared === true,
  };
}

export const accountQueries = {
  /** The caller's central accounts from auth (own and shared); empty without an SSO sign-in. */
  async list(request: Request): Promise<{ value: { accounts: ExchangeAccount[] } }> {
    const sso = await getSsoContextFromRequest(request);
    if (!sso) return { value: { accounts: [] } };
    const { status, body } = await proxyMeExchanges({ bearer: sso.bearer, method: 'GET' });
    if (status === 401 || status === 403) throw ContractError.of('UNAUTHORIZED', 'The accounts service did not accept the sign-in.');
    if (status >= 400) throw ContractError.of('UPSTREAM_UNAVAILABLE', `The accounts service answered ${status}.`);
    const rows = Array.isArray(body) ? body : body && typeof body === 'object' && Array.isArray((body as { accounts?: unknown }).accounts) ? (body as { accounts: unknown[] }).accounts : [];
    return { value: { accounts: rows.flatMap((row) => toExchangeAccount(row) ?? []) } };
  },

  async balances(request: Request, q: AccountScope & { wallet?: string }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'balances', 'spot'), (p) => p.account!.balances({ ...req, ...(q.wallet ? { wallet: q.wallet } : {}) }));
  },

  async orders(request: Request, q: AccountScope & { symbol?: string; status: 'open' | 'all'; since_us?: number; limit?: number }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'orders', 'spot'), (p) =>
      p.account!.orders({
        ...req,
        status: q.status,
        ...(q.symbol ? { symbol: q.symbol } : {}),
        ...(q.since_us === undefined ? {} : { since_us: asTsUs(q.since_us) }),
        ...(q.limit === undefined ? {} : { limit: q.limit }),
      }),
    );
  },

  async positions(request: Request, q: AccountScope & { symbols?: string[] }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'positions', 'futures'), (p) =>
      p.account!.positions({ ...req, ...(q.symbols && q.symbols.length > 0 ? { symbols: q.symbols } : {}) }),
    );
  },

  async myTrades(request: Request, q: AccountScope & { symbol?: string; since_us?: number; limit?: number }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'my_trades', 'spot'), (p) =>
      p.account!.myTrades({
        ...req,
        ...(q.symbol ? { symbol: q.symbol } : {}),
        ...(q.since_us === undefined ? {} : { since_us: asTsUs(q.since_us) }),
        ...(q.limit === undefined ? {} : { limit: q.limit }),
      }),
    );
  },
};
