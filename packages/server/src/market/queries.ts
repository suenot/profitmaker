import { asTsUs, type ExchangeAccount, type Market, type Timeframe } from '@profitmaker/types/contract';
import { withCentralAccount } from '../providers/centralAccount';
import { getSsoContextFromRequest } from '../middleware/requireUser';
import { AuthAccountsError, fetchCredentials, proxyMeExchanges } from '../services/authAccounts';
import { ContractError } from './errors';
import { marketRegistry } from './index';
import type { AccountApi, AccountRequest, MarketProvider, OrderRequest } from './provider';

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
async function accountRequest(request: Request, q: AccountScope, want: 'read' | 'trade' = 'read'): Promise<AccountRequest> {
  const ctx = await getSsoContextFromRequest(request);
  if (!ctx) throw ContractError.of('UNAUTHORIZED', 'account data needs an SSO sign-in');
  return accountRequestFor(ctx.ssoUserId, q, want);
}

/** The account's keys for an SSO identity, fetched server-to-server (also with no request: conditional orders firing). */
export async function accountRequestFor(ssoUserId: string, q: AccountScope, want: 'read' | 'trade' = 'read'): Promise<AccountRequest> {
  try {
    const creds = await fetchCredentials({ ssoUserId, credentialId: q.account_id, want });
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

const scope = (q: AccountScope, dataType: 'balances' | 'orders' | 'positions' | 'my_trades' | 'ledger' | 'leverage' | 'transfers', fallback: Market) => ({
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

  async ledger(request: Request, q: AccountScope & { wallet?: string; currency?: string; since_us?: number; limit?: number }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'ledger', 'spot'), (p) => {
      if (!p.account?.ledger) throw ContractError.of('NOT_SUPPORTED', `provider ${p.id} reads no ledger`);
      return p.account.ledger({
        ...req,
        ...(q.wallet ? { wallet: q.wallet } : {}),
        ...(q.currency ? { currency: q.currency } : {}),
        ...(q.since_us === undefined ? {} : { since_us: asTsUs(q.since_us) }),
        ...(q.limit === undefined ? {} : { limit: q.limit }),
      });
    });
  },

  async leverageMarkets(request: Request, q: AccountScope & { market_type?: 'swap' | 'future' }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'leverage', 'futures'), (p) =>
      need(p, 'leverageMarkets').leverageMarkets!({ ...req, ...(q.market_type ? { market_type: q.market_type } : {}) }),
    );
  },

  async leverages(request: Request, q: AccountScope & { symbols?: string[]; refresh?: boolean }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'leverage', 'futures'), (p) =>
      need(p, 'leverages').leverages!({ ...req, ...(q.symbols?.length ? { symbols: q.symbols } : {}), ...(q.refresh ? { refresh: true } : {}) }),
    );
  },

  async transferWallets(request: Request, q: AccountScope) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'transfers', 'spot'), (p) => need(p, 'transferWallets').transferWallets!(req));
  },

  async transferBalances(request: Request, q: AccountScope & { wallet: string }) {
    const req = await accountRequest(request, q);
    return marketRegistry.call(scope(q, 'transfers', 'spot'), (p) => need(p, 'transferBalances').transferBalances!({ ...req, wallet: q.wallet }));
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

type OrderInput = AccountScope & OrderRequest;

/** The provider's account API when it has `what`, or NOT_SUPPORTED. */
function need(p: MarketProvider, what: keyof AccountApi): AccountApi {
  if (!p.account?.[what]) throw ContractError.of('NOT_SUPPORTED', `provider ${p.id} cannot ${what}`);
  return p.account;
}

/** The trading account of a provider, or NOT_SUPPORTED. */
function tradingOf(p: MarketProvider, what: 'placeOrder' | 'cancelOrder'): Required<Pick<AccountApi, typeof what>> {
  const fn = p.account?.[what];
  if (!fn) throw ContractError.of('NOT_SUPPORTED', `provider ${p.id} cannot trade`);
  return { [what]: fn.bind(p.account) } as Required<Pick<AccountApi, typeof what>>;
}

/** Places one order with the account's keys on one provider only (never retried elsewhere). */
function placeWith(req: AccountRequest, q: OrderInput) {
  const order: OrderRequest = {
    symbol: q.symbol,
    side: q.side,
    type: q.type,
    amount: q.amount,
    ...(q.type === 'limit' && q.price !== undefined ? { price: q.price } : {}),
    ...(q.reduce_only ? { reduce_only: true } : {}),
    ...(q.post_only ? { post_only: true } : {}),
    ...(q.time_in_force ? { time_in_force: q.time_in_force } : {}),
    ...(q.client_order_id ? { client_order_id: q.client_order_id } : {}),
    ...(q.trigger_price !== undefined && q.trigger_when ? { trigger_price: q.trigger_price, trigger_when: q.trigger_when } : {}),
    ...(q.take_profit ? { take_profit: { trigger_price: q.take_profit.trigger_price } } : {}),
    ...(q.stop_loss ? { stop_loss: { trigger_price: q.stop_loss.trigger_price } } : {}),
  };
  return marketRegistry.callOnce(scope(q, 'orders', 'spot'), (p) => tradingOf(p, 'placeOrder').placeOrder({ ...req, order }));
}

/**
 * Orders through central accounts: the keys are asked for with trade access
 * (a read-only account or share gets FORBIDDEN), and an order goes to one
 * provider only (no failover, see MarketRegistry.callOnce).
 */
export const tradeQueries = {
  async place(request: Request, q: OrderInput) {
    return placeWith(await accountRequest(request, q, 'trade'), q);
  },

  /** An order for an SSO identity with no request (a conditional order firing); the keys are asked for with trade access. */
  async placeFor(ssoUserId: string, q: OrderInput) {
    return placeWith(await accountRequestFor(ssoUserId, q, 'trade'), q);
  },
  async cancel(request: Request, q: AccountScope & { symbol: string; order_id: string }) {
    const req = await accountRequest(request, q, 'trade');
    const r = await marketRegistry.callOnce(scope(q, 'orders', 'spot'), (p) => tradingOf(p, 'cancelOrder').cancelOrder({ ...req, symbol: q.symbol, order_id: q.order_id }));
    return { ...r, value: { account_id: q.account_id, order_id: q.order_id, order: r.value } };
  },

  /** Cancels the open orders of a symbol one by one; each failure is reported, the rest go on. */
  async cancelAll(request: Request, q: AccountScope & { symbol: string }) {
    const req = await accountRequest(request, q, 'trade');
    const open = await marketRegistry.callOnce(scope(q, 'orders', 'spot'), (p) => p.account!.orders({ ...req, status: 'open', symbol: q.symbol }));
    const provider = marketRegistry.get(open.provider)!;
    const canceled: string[] = [];
    const failed: { order_id: string; message: string }[] = [];
    for (const o of open.value.orders) {
      try {
        await tradingOf(provider, 'cancelOrder').cancelOrder({ ...req, symbol: q.symbol, order_id: o.id });
        canceled.push(o.id);
      } catch (error) {
        failed.push({ order_id: o.id, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { value: { account_id: q.account_id, canceled, failed }, provider: open.provider };
  },

  /** Leverage of up to 20 pairs; keys with trade access, one provider only. */
  async setLeverage(request: Request, q: AccountScope & { symbols: string[]; leverage: number | 'max' }) {
    const req = await accountRequest(request, q, 'trade');
    return marketRegistry.callOnce(scope(q, 'leverage', 'futures'), (p) => need(p, 'setLeverage').setLeverage!({ ...req, symbols: q.symbols, leverage: q.leverage }));
  },

  /** A move between two wallets; keys with trade access, one provider only (never repeated elsewhere). */
  async transfer(request: Request, q: AccountScope & { currency: string; amount: number; from: string; to: string }) {
    const req = await accountRequest(request, q, 'trade');
    return marketRegistry.callOnce(scope(q, 'transfers', 'spot'), (p) =>
      need(p, 'transfer').transfer!({ ...req, currency: q.currency, amount: q.amount, from: q.from, to: q.to }),
    );
  },
};
