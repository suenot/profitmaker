import { Elysia } from 'elysia';
import { z } from 'zod';
import {
  asTsUs,
  exchangeIdSchema,
  marketSchema,
  symbolSchema,
  timeframeSchema,
  type ApiError,
  type Market,
} from '@profitmaker/types/contract';
import { ContractError, marketRegistry, toContractError } from '../market';
import { withCentralAccount } from '../providers/centralAccount';
import { getSsoContextFromRequest } from '../middleware/requireUser';
import { AuthAccountsError, fetchCredentials } from '../services/authAccounts';
import type { AccountRequest } from '../market/provider';

/**
 * Contract v1 over HTTP: `/api/v2/providers`, `/api/v2/market/*` and the
 * read-only `/api/v2/account/*`. Answers are the contract objects themselves;
 * failures are `{ error: ErrorBody }` with the status of the error code. The
 * provider that answered is named in the `X-Profitmaker-Provider` header.
 */

type SetLike = { status?: number | string; headers: Record<string, string | number> };

const providerParam = z.string().min(1).max(64).optional();
const limitParam = z.coerce.number().int().positive().max(1000).optional();
const sinceParam = z.coerce.number().int().nonnegative().optional();

const marketQuery = z.object({ exchange: exchangeIdSchema, market: marketSchema.default('spot'), provider: providerParam });
const instrumentQuery = marketQuery.extend({ symbol: symbolSchema });
const bookQuery = instrumentQuery.extend({ limit: limitParam });
const tradesQuery = instrumentQuery.extend({ since_us: sinceParam, limit: limitParam });
const candlesQuery = instrumentQuery.extend({ timeframe: timeframeSchema.default('1m'), since_us: sinceParam, limit: limitParam });

const accountQuery = z.object({
  account_id: z.string().min(1).max(128),
  exchange: exchangeIdSchema,
  market: marketSchema.optional(),
  provider: providerParam,
});
const balancesQuery = accountQuery.extend({ wallet: z.string().min(1).max(32).optional() });
const ordersQuery = accountQuery.extend({
  symbol: symbolSchema.optional(),
  status: z.enum(['open', 'all']).default('open'),
  since_us: sinceParam,
  limit: limitParam,
});
const positionsQuery = accountQuery.extend({ symbols: z.string().max(4096).optional() });
const myTradesQuery = accountQuery.extend({ symbol: symbolSchema.optional(), since_us: sinceParam, limit: limitParam });

function parse<S extends z.ZodType>(schema: S, query: unknown): z.output<S> {
  const parsed = schema.safeParse(query);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw ContractError.of('BAD_REQUEST', issue ? `${issue.path.join('.') || 'query'}: ${issue.message}` : 'invalid query');
  }
  return parsed.data;
}

async function respond<T>(set: SetLike, run: () => Promise<{ value: T; provider?: string }>): Promise<T | ApiError> {
  try {
    const { value, provider } = await run();
    if (provider) set.headers['x-profitmaker-provider'] = provider;
    return value;
  } catch (error) {
    const failure = toContractError(error);
    if (failure.body.code === 'INTERNAL') console.error('[v2]', error);
    set.status = failure.status;
    return { error: failure.body };
  }
}

const notFoundIfNull = <T>(value: T | null, what: string): T => {
  if (value === null) throw ContractError.of('NOT_FOUND', what);
  return value;
};

/** The keys of a central account, resolved for the caller's SSO identity (read access). */
async function accountRequest(request: Request, q: { account_id: string; exchange: string; market?: Market }): Promise<AccountRequest> {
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

export const v2Routes = new Elysia({ prefix: '/api/v2' })
  .get('/providers', () => ({ providers: marketRegistry.info() }))

  .get('/market/exchanges', ({ set }) =>
    respond(set, async () => {
      const lists = await Promise.allSettled(marketRegistry.providers().map((p) => p.exchanges()));
      const all = new Set<string>();
      for (const r of lists) if (r.status === 'fulfilled') for (const id of r.value) all.add(id);
      return { value: { exchanges: [...all].sort() } };
    }),
  )

  .get('/market/symbols', ({ query, set }) =>
    respond(set, async () => {
      const q = parse(marketQuery, query);
      const r = await marketRegistry.call(q, (p) => p.symbols(q.exchange, q.market));
      return { value: { exchange: q.exchange, market: q.market, symbols: r.value }, provider: r.provider };
    }),
  )

  .get('/market/info', ({ query, set }) =>
    respond(set, async () => {
      const q = parse(instrumentQuery, query);
      const r = await marketRegistry.call(q, (p) => p.marketInfo(q));
      return { value: notFoundIfNull(r.value, `${q.exchange} does not list ${q.symbol}`), provider: r.provider };
    }),
  )

  .get('/market/ticker', ({ query, set }) =>
    respond(set, async () => {
      const q = parse(instrumentQuery, query);
      return marketRegistry.call({ ...q, dataType: 'ticker' }, (p) => p.ticker(q));
    }),
  )

  .get('/market/orderbook', ({ query, set }) =>
    respond(set, async () => {
      const q = parse(bookQuery, query);
      return marketRegistry.call({ ...q, dataType: 'orderbook' }, (p) => p.orderBook(q));
    }),
  )

  .get('/market/trades', ({ query, set }) =>
    respond(set, async () => {
      const q = parse(tradesQuery, query);
      const req = { ...q, since_us: q.since_us === undefined ? undefined : asTsUs(q.since_us) };
      return marketRegistry.call({ ...q, dataType: 'trades' }, (p) => p.trades(req));
    }),
  )

  .get('/market/candles', ({ query, set }) =>
    respond(set, async () => {
      const q = parse(candlesQuery, query);
      const req = { ...q, since_us: q.since_us === undefined ? undefined : asTsUs(q.since_us) };
      return marketRegistry.call({ ...q, dataType: 'candles' }, (p) => p.candles(req));
    }),
  )

  .get('/market/futures-stats', ({ query, set }) =>
    respond(set, async () => {
      const q = parse(instrumentQuery, query);
      const r = await marketRegistry.call({ ...q, dataType: 'futures_stats' }, async (p) => {
        if (!p.futuresStats) throw ContractError.of('NOT_SUPPORTED', `provider ${p.id} has no futures stats`);
        return p.futuresStats(q);
      });
      return { value: notFoundIfNull(r.value, `${q.exchange} has no derivatives market for ${q.symbol}`), provider: r.provider };
    }),
  )

  .get('/account/balances', ({ query, request, set }) =>
    respond(set, async () => {
      const q = parse(balancesQuery, query);
      const req = await accountRequest(request, q);
      return marketRegistry.call({ exchange: q.exchange, market: q.market ?? 'spot', dataType: 'balances', provider: q.provider }, (p) =>
        p.account!.balances({ ...req, ...(q.wallet ? { wallet: q.wallet } : {}) }),
      );
    }),
  )

  .get('/account/orders', ({ query, request, set }) =>
    respond(set, async () => {
      const q = parse(ordersQuery, query);
      const req = await accountRequest(request, q);
      return marketRegistry.call({ exchange: q.exchange, market: q.market ?? 'spot', dataType: 'orders', provider: q.provider }, (p) =>
        p.account!.orders({
          ...req,
          status: q.status,
          ...(q.symbol ? { symbol: q.symbol } : {}),
          ...(q.since_us === undefined ? {} : { since_us: asTsUs(q.since_us) }),
          ...(q.limit === undefined ? {} : { limit: q.limit }),
        }),
      );
    }),
  )

  .get('/account/positions', ({ query, request, set }) =>
    respond(set, async () => {
      const q = parse(positionsQuery, query);
      const req = await accountRequest(request, q);
      const symbols = q.symbols?.split(',').map((s) => s.trim()).filter(Boolean);
      return marketRegistry.call({ exchange: q.exchange, market: q.market ?? 'futures', dataType: 'positions', provider: q.provider }, (p) =>
        p.account!.positions({ ...req, ...(symbols && symbols.length > 0 ? { symbols } : {}) }),
      );
    }),
  )

  .get('/account/my-trades', ({ query, request, set }) =>
    respond(set, async () => {
      const q = parse(myTradesQuery, query);
      const req = await accountRequest(request, q);
      return marketRegistry.call({ exchange: q.exchange, market: q.market ?? 'spot', dataType: 'my_trades', provider: q.provider }, (p) =>
        p.account!.myTrades({
          ...req,
          ...(q.symbol ? { symbol: q.symbol } : {}),
          ...(q.since_us === undefined ? {} : { since_us: asTsUs(q.since_us) }),
          ...(q.limit === undefined ? {} : { limit: q.limit }),
        }),
      );
    }),
  );
