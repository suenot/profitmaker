import { asTsUs, nowUs, type ExchangeAccounts, type FootprintTimeframe, type Market, type Timeframe } from '@profitmaker/types/contract';
import type { SentOnceCommand } from '@profitmaker/types/unknown-outcome';
import { withCentralAccount } from '../providers/centralAccount';
import { getBootstrapUser } from '../services/bootstrapUser';
import { getLocalSessionFromRequest, getSsoContextFromRequest, isLocalPageRequest } from '../middleware/requireUser';
import { agentGrantOfRequest } from '../services/agentTokens';
import { canonicalAccountId, forgetKeys, listAccounts, resolveKeys } from '../keys/registry';
import { KeyError, ownerFromKey, type KeyOwner } from '../keys/types';
import { heldSignIns } from '../services/heldSignIns';
export { toExchangeAccount } from '../keys/authSource';
import { ContractError, keysRefused, sentOnceError, toContractError } from './errors';
import { carriesClientOrderId, newClientOrderId } from './clientOrderId';
import type { Footprints } from './footprints';
import { marketRegistry } from './index';
import { checkOrderLeverage } from './leverage';
import { placeAndFind } from './orderLookup';
import type { AccountApi, AccountRequest, MarketProvider, OrderRequest } from './provider';
import type { ResolveRequest } from './registry';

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

/** The tapes of the stream hub, handed over at the start of the server. */
let footprints: Pick<Footprints, 'read'> | null = null;
export const setFootprints = (value: Pick<Footprints, 'read'> | null): void => {
  footprints = value;
};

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

  async footprint(q: InstrumentScope & { timeframe: FootprintTimeframe; limit?: number }) {
    if (!footprints) throw ContractError.of('NOT_SUPPORTED', 'this server keeps no footprints');
    const { limit, ...channel } = q;
    return footprints.read(channel, limit);
  },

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

/**
 * Whose exchange accounts a request may use: the owner of a local install when
 * its own page asks, or its agent session when the owner's policy lets it read
 * accounts; an SSO identity; or whoever signed in with email and password on
 * this server. Null for anyone else: an API token reads no account data.
 */
export async function ownerOf(request: Request): Promise<KeyOwner | null> {
  if (isLocalPageRequest(request)) return { kind: 'local', userId: (await getBootstrapUser()).id };
  if (agentGrantOfRequest(request)?.accounts) return { kind: 'local', userId: (await getBootstrapUser()).id, agent: true };
  const sso = await getSsoContextFromRequest(request);
  if (sso) return { kind: 'sso', ssoUserId: sso.ssoUserId, bearer: sso.bearer };
  const session = await getLocalSessionFromRequest(request);
  return session ? { kind: 'local', userId: session.id } : null;
}

/** For a caller that is nobody's own sign-in (an API token): what it can do about it. */
export const NEEDS_OWN_SIGN_IN = 'an access token uses no exchange accounts: sign in as yourself, or use the page of a local install';

/** The keys of an account for the caller (read access unless asked). */
async function accountRequest(request: Request, q: AccountScope, want: 'read' | 'trade' = 'read'): Promise<AccountRequest> {
  const agent = agentGrantOfRequest(request);
  // Its token has no trade access to begin with (grantedAccess); keys for trading are refused here as well.
  if (agent && want === 'trade') throw ContractError.of('FORBIDDEN', 'an agent proposes orders; the owner places them');
  if (agent && !agent.accounts) throw ContractError.of('FORBIDDEN', 'the agent policy gives this session no exchange accounts');
  const owner = await ownerOf(request);
  if (!owner) throw ContractError.of('UNAUTHORIZED', NEEDS_OWN_SIGN_IN);
  return accountRequestForOwner(owner, q, want);
}

/**
 * The account's keys for a stored owner (conditional orders firing with no
 * request): an SSO id, or local:<userId>. An SSO owner's keys come on the
 * standing grant of the order when it has one (services/standingGrants.ts),
 * else, or when that is over, on the sign-in the server still holds
 * (services/heldSignIns.ts).
 */
export async function accountRequestFor(ownerKeyValue: string, q: AccountScope, want: 'read' | 'trade' = 'read', grantId?: string | null): Promise<AccountRequest> {
  const owner = ownerFromKey(ownerKeyValue);
  if (owner.kind !== 'sso') return accountRequestForOwner(owner, q, want);
  if (grantId) {
    try {
      return await accountRequestForOwner({ ...owner, grantId }, q, want);
    } catch (error) {
      if (!(error instanceof ContractError && error.body.code === 'UNAUTHORIZED')) throw error;
    }
  }
  const bearer = heldSignIns.token(owner.ssoUserId);
  try {
    return await accountRequestForOwner(bearer ? { ...owner, bearer } : owner, q, want);
  } catch (error) {
    // The owner reads this when they are back: say what happened and what to do.
    if (error instanceof ContractError && error.body.code === 'UNAUTHORIZED') throw ContractError.of('UNAUTHORIZED', NO_SIGN_IN);
    throw error;
  }
}
/** Their sign-in ended, or the server restarted and they have not been here since. */
const NO_SIGN_IN = 'When the price was reached, the server had no valid sign-in of yours, so no order was sent. Set it again if you still want it.';

/** The account's keys from its key source, as a provider config. Key material never reaches an error text. */
export async function accountRequestForOwner(owner: KeyOwner, q: AccountScope, want: 'read' | 'trade' = 'read'): Promise<AccountRequest> {
  try {
    const creds = await resolveKeys(owner, q.account_id, want, q.exchange);
    // One identity per account whatever its spelling: a provider keys its state (a paper account) on it.
    const accountId = canonicalAccountId(q.account_id);
    const config = withCentralAccount({ exchangeId: q.exchange, marketType: q.market, apiKey: creds.apiKey, secret: creds.secret, password: creds.password }, accountId);
    return { exchange: q.exchange, ...(q.market ? { market: q.market } : {}), accountId, config };
  } catch (error) {
    if (error instanceof KeyError) throw ContractError.of(error.code, error.message);
    throw ContractError.of('UPSTREAM_UNAVAILABLE', 'failed to resolve account credentials');
  }
}

const scope = (q: AccountScope, dataType: 'balances' | 'orders' | 'positions' | 'my_trades' | 'ledger' | 'leverage' | 'transfers', fallback: Market) => ({
  exchange: q.exchange,
  market: q.market ?? fallback,
  dataType,
  provider: q.provider,
});

/**
 * A call with the keys of an account. When the exchange refuses the keys, the
 * copy kept in memory is dropped, so keys corrected since are read at once.
 */
const dropRefusedKeys =
  <T>(req: AccountRequest, run: (p: MarketProvider) => Promise<T>) =>
  async (p: MarketProvider): Promise<T> => {
    try {
      return await run(p);
    } catch (error) {
      if (keysRefused(error)) forgetKeys(req.accountId);
      throw error;
    }
  };
const readAccount = <T>(req: AccountRequest, at: ResolveRequest, run: (p: MarketProvider) => Promise<T>) => marketRegistry.call(at, dropRefusedKeys(req, run));
/** One provider only: a change on the exchange is never repeated elsewhere. */
const tradeAccount = <T>(req: AccountRequest, at: ResolveRequest, run: (p: MarketProvider) => Promise<T>) => marketRegistry.callOnce(at, dropRefusedKeys(req, run));
/** For what must not be sent twice either: with no clear answer the error says the outcome is unknown. */
const sendOnce = <T>(command: SentOnceCommand, req: AccountRequest, at: ResolveRequest, run: (p: MarketProvider) => Promise<T>) => {
  const guarded = dropRefusedKeys(req, run);
  const sent = marketRegistry.callOnce(at, (p) => guarded(p).catch((error: unknown) => Promise.reject(sentOnceError(error, command))));
  const answered = sent.then(
    () => undefined,
    () => undefined,
  );
  onTheirWay.add(answered);
  void answered.then(() => onTheirWay.delete(answered));
  return sent;
};
/** Orders and transfers sent and not answered yet. */
const onTheirWay = new Set<Promise<void>>();
/** Waits until every order and transfer on its way has its answer (a clean stop of the server). */
export async function sendsAnswered(): Promise<void> {
  while (onTheirWay.size > 0) await Promise.all(Array.from(onTheirWay));
}

export const accountQueries = {
  /** The caller's accounts from every key source it has (metadata only); empty for an API token. */
  async list(request: Request): Promise<{ value: ExchangeAccounts }> {
    const owner = await ownerOf(request);
    if (!owner) return { value: { accounts: [] } };
    try {
      return { value: await listAccounts(owner) };
    } catch (error) {
      if (error instanceof KeyError) throw ContractError.of(error.code, error.message);
      throw error;
    }
  },

  async balances(request: Request, q: AccountScope & { wallet?: string }) {
    const req = await accountRequest(request, q);
    return readAccount(req, scope(q, 'balances', 'spot'), (p) => p.account!.balances({ ...req, ...(q.wallet ? { wallet: q.wallet } : {}) }));
  },

  async orders(request: Request, q: AccountScope & { symbol?: string; status: 'open' | 'all'; since_us?: number; limit?: number }) {
    const req = await accountRequest(request, q);
    return readAccount(req, scope(q, 'orders', 'spot'), (p) =>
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
    return readAccount(req, scope(q, 'positions', 'futures'), (p) =>
      p.account!.positions({ ...req, ...(q.symbols && q.symbols.length > 0 ? { symbols: q.symbols } : {}) }),
    );
  },

  async ledger(request: Request, q: AccountScope & { wallet?: string; currency?: string; since_us?: number; limit?: number }) {
    const req = await accountRequest(request, q);
    return readAccount(req, scope(q, 'ledger', 'spot'), (p) => {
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
    return readAccount(req, scope(q, 'leverage', 'futures'), (p) =>
      need(p, 'leverageMarkets').leverageMarkets!({ ...req, ...(q.market_type ? { market_type: q.market_type } : {}) }),
    );
  },

  async leverages(request: Request, q: AccountScope & { symbols?: string[]; refresh?: boolean }) {
    const req = await accountRequest(request, q);
    return readAccount(req, scope(q, 'leverage', 'futures'), (p) =>
      need(p, 'leverages').leverages!({ ...req, ...(q.symbols?.length ? { symbols: q.symbols } : {}), ...(q.refresh ? { refresh: true } : {}) }),
    );
  },

  async transferWallets(request: Request, q: AccountScope) {
    const req = await accountRequest(request, q);
    return readAccount(req, scope(q, 'transfers', 'spot'), (p) => need(p, 'transferWallets').transferWallets!(req));
  },

  async transferBalances(request: Request, q: AccountScope & { wallet: string }) {
    const req = await accountRequest(request, q);
    return readAccount(req, scope(q, 'transfers', 'spot'), (p) => need(p, 'transferBalances').transferBalances!({ ...req, wallet: q.wallet }));
  },

  async myTrades(request: Request, q: AccountScope & { symbol?: string; since_us?: number; limit?: number }) {
    const req = await accountRequest(request, q);
    return readAccount(req, scope(q, 'my_trades', 'spot'), (p) =>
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

/** An order is looked for among those placed since a minute before it was sent: the exchange's clock may be behind. */
const CLOCK_SKEW_US = 60_000_000;

/**
 * Places one order with the account's keys on one provider only (never retried
 * elsewhere). When the exchange does not answer, the order is looked for there.
 */
function placeWith(req: AccountRequest, q: OrderInput) {
  checkOrderLeverage(q);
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
    ...(q.leverage !== undefined ? { leverage: q.leverage } : {}),
  };
  return sendOnce('orders.place', req, scope(q, 'orders', 'spot'), (p) => {
    const { placeOrder } = tradingOf(p, 'placeOrder');
    // Every order gets an id where the exchange keeps one: without it an order with no answer cannot be found.
    const id = q.client_order_id ?? newClientOrderId(req.exchange);
    if (!id) return placeOrder({ ...req, order });
    const since_us = asTsUs(nowUs() - CLOCK_SKEW_US);
    // A trigger order waits in a list of its own on most exchanges, so it is not looked for.
    const canFind = p.account?.findOrder && carriesClientOrderId(req.exchange) && order.trigger_price === undefined;
    return placeAndFind(
      () => placeOrder({ ...req, order: { ...order, client_order_id: id } }),
      canFind ? () => p.account!.findOrder!({ ...req, symbol: q.symbol, client_order_id: id, since_us }) : null,
    );
  });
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
  async placeFor(ssoUserId: string, q: OrderInput, grantId?: string | null) {
    return placeWith(await accountRequestFor(ssoUserId, q, 'trade', grantId), q);
  },

  /** Looks for an order of placeFor by its client order id, with the same keys; null when the exchange does not list it. */
  async findFor(ssoUserId: string, q: AccountScope & { symbol: string; client_order_id: string; since_us: number }, grantId?: string | null) {
    const req = await accountRequestFor(ssoUserId, q, 'trade', grantId);
    const find = { ...req, symbol: q.symbol, client_order_id: q.client_order_id, since_us: asTsUs(q.since_us) };
    return tradeAccount(req, scope(q, 'orders', 'spot'), (p) => need(p, 'findOrder').findOrder!(find));
  },
  async cancel(request: Request, q: AccountScope & { symbol: string; order_id: string }) {
    const req = await accountRequest(request, q, 'trade');
    const r = await tradeAccount(req, scope(q, 'orders', 'spot'), (p) => tradingOf(p, 'cancelOrder').cancelOrder({ ...req, symbol: q.symbol, order_id: q.order_id }));
    return { ...r, value: { account_id: q.account_id, order_id: q.order_id, order: r.value } };
  },

  /** Cancels the open orders of a symbol one by one; each failure is reported, the rest go on. */
  async cancelAll(request: Request, q: AccountScope & { symbol: string }) {
    const req = await accountRequest(request, q, 'trade');
    const open = await tradeAccount(req, scope(q, 'orders', 'spot'), (p) => p.account!.orders({ ...req, status: 'open', symbol: q.symbol }));
    const provider = marketRegistry.get(open.provider)!;
    const canceled: string[] = [];
    const failed: { order_id: string; message: string }[] = [];
    for (const o of open.value.orders) {
      try {
        await tradingOf(provider, 'cancelOrder').cancelOrder({ ...req, symbol: q.symbol, order_id: o.id });
        canceled.push(o.id);
      } catch (error) {
        failed.push({ order_id: o.id, message: toContractError(error).body.message });
      }
    }
    return { value: { account_id: q.account_id, canceled, failed }, provider: open.provider };
  },

  /** Leverage of up to 20 pairs; keys with trade access, one provider only. */
  async setLeverage(request: Request, q: AccountScope & { symbols: string[]; leverage: number | 'max' }) {
    const req = await accountRequest(request, q, 'trade');
    return tradeAccount(req, scope(q, 'leverage', 'futures'), (p) => need(p, 'setLeverage').setLeverage!({ ...req, symbols: q.symbols, leverage: q.leverage }));
  },

  /** A move between two wallets; keys with trade access, one provider only (never repeated elsewhere). */
  async transfer(request: Request, q: AccountScope & { currency: string; amount: number; from: string; to: string }) {
    const req = await accountRequest(request, q, 'trade');
    return sendOnce('account.transfer', req, scope(q, 'transfers', 'spot'), (p) =>
      need(p, 'transfer').transfer!({ ...req, currency: q.currency, amount: q.amount, from: q.from, to: q.to }),
    );
  },
};