import { Elysia } from 'elysia';
import { z } from 'zod';
import {
  exchangeIdSchema,
  FOOTPRINT_MAX_BARS,
  footprintTimeframeSchema,
  marginModeSchema,
  marketSchema,
  symbolSchema,
  timeframeSchema,
  type ApiError,
} from '@profitmaker/types/contract';
import { ContractError, toContractError } from '../market';
import { marketRegistry } from '../market';
import { accountQueries, marketQueries } from '../market/queries';

/**
 * Contract v1 over HTTP: `/api/v2/providers`, `/api/v2/market/*` and the
 * read-only `/api/v2/account/*`. Answers are the contract objects themselves;
 * failures are `{ error: ErrorBody }` with the status of the error code. The
 * provider that answered is named in the `X-Profitmaker-Provider` header.
 * The same reads are commands (market.*, account.*) at /api/v2/commands.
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
const footprintQuery = instrumentQuery.extend({
  timeframe: footprintTimeframeSchema.default('1m'),
  limit: z.coerce.number().int().positive().max(FOOTPRINT_MAX_BARS).optional(),
});

const accountQuery = z.object({
  account_id: z.string().min(1).max(128),
  exchange: exchangeIdSchema,
  market: marketSchema.optional(),
  provider: providerParam,
});
const needsMarginMode = (v: { market?: string; margin_mode?: string }) => v.market !== 'margin' || v.margin_mode !== undefined;
const marginModeOnlyOnMargin = (v: { market?: string; margin_mode?: string }) => v.margin_mode === undefined || v.market === 'margin';

const balancesQuery = accountQuery
  .extend({ wallet: z.string().min(1).max(32).optional(), symbol: symbolSchema.optional() })
  .refine((v) => v.symbol === undefined || v.wallet === 'isolated', {
    message: 'symbol is only valid with wallet: "isolated"',
    path: ['symbol'],
  });
const ordersQuery = accountQuery
  .extend({
    symbol: symbolSchema.optional(),
    status: z.enum(['open', 'all']).default('open'),
    margin_mode: marginModeSchema.optional(),
    since_us: sinceParam,
    limit: limitParam,
  })
  .refine(needsMarginMode, { message: 'margin_mode is required with market: "margin"', path: ['margin_mode'] })
  .refine(marginModeOnlyOnMargin, { message: 'margin_mode is only valid with market: "margin"', path: ['margin_mode'] });
const positionsQuery = accountQuery.extend({ symbols: z.string().max(4096).optional() });
const myTradesQuery = accountQuery
  .extend({
    symbol: symbolSchema.optional(),
    margin_mode: marginModeSchema.optional(),
    since_us: sinceParam,
    limit: limitParam,
  })
  .refine(needsMarginMode, { message: 'margin_mode is required with market: "margin"', path: ['margin_mode'] })
  .refine(marginModeOnlyOnMargin, { message: 'margin_mode is only valid with market: "margin"', path: ['margin_mode'] });
const futuresAccountQuery = accountQuery.extend({ market: marketSchema.default('futures') });
const leverageMarketsQuery = futuresAccountQuery.extend({ market_type: z.enum(['swap', 'future']).optional() });
const leveragesQuery = futuresAccountQuery.extend({ symbols: z.string().max(4096).optional(), refresh: z.enum(['true', 'false']).optional() });
const transferBalancesQuery = accountQuery
  .extend({ wallet: z.string().min(1).max(32), symbol: symbolSchema.optional() })
  .refine((v) => v.wallet !== 'isolated' || v.symbol !== undefined, {
    message: 'symbol is required with wallet: "isolated"',
    path: ['symbol'],
  })
  .refine((v) => v.wallet === 'isolated' || v.symbol === undefined, {
    message: 'symbol is only valid with wallet: "isolated"',
    path: ['symbol'],
  });
const ledgerQuery = accountQuery.extend({
  wallet: z.string().min(1).max(32).optional(),
  currency: z.string().min(1).max(32).optional(),
  since_us: sinceParam,
  limit: limitParam,
});

export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw ContractError.of('BAD_REQUEST', issue ? `${issue.path.join('.') || 'input'}: ${issue.message}` : 'invalid input');
  }
  return parsed.data;
}

export async function respond<T>(set: SetLike, run: () => Promise<{ value: T; provider?: string }>): Promise<T | ApiError> {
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

export const v2Routes = new Elysia({ prefix: '/api/v2' })
  .get('/providers', () => ({ providers: marketRegistry.info() }))
  .get('/market/exchanges', ({ set }) => respond(set, () => marketQueries.exchanges()))
  .get('/market/symbols', ({ query, set }) => respond(set, () => marketQueries.symbols(parseInput(marketQuery, query))))
  .get('/market/info', ({ query, set }) => respond(set, () => marketQueries.info(parseInput(instrumentQuery, query))))
  .get('/market/ticker', ({ query, set }) => respond(set, () => marketQueries.ticker(parseInput(instrumentQuery, query))))
  .get('/market/orderbook', ({ query, set }) => respond(set, () => marketQueries.orderbook(parseInput(bookQuery, query))))
  .get('/market/trades', ({ query, set }) => respond(set, () => marketQueries.trades(parseInput(tradesQuery, query))))
  .get('/market/candles', ({ query, set }) => respond(set, () => marketQueries.candles(parseInput(candlesQuery, query))))
  .get('/market/footprint', ({ query, set }) => respond(set, () => marketQueries.footprint(parseInput(footprintQuery, query))))
  .get('/market/futures-stats', ({ query, set }) => respond(set, () => marketQueries.futuresStats(parseInput(instrumentQuery, query))))
  .get('/account/list', ({ request, set }) => respond(set, () => accountQueries.list(request)))
  .get('/account/balances', ({ query, request, set }) =>
    respond(set, () => accountQueries.balances(request, parseInput(balancesQuery, query))),
  )
  .get('/account/orders', ({ query, request, set }) => respond(set, () => accountQueries.orders(request, parseInput(ordersQuery, query))))
  .get('/account/positions', ({ query, request, set }) =>
    respond(set, async () => {
      const { symbols: list, ...q } = parseInput(positionsQuery, query);
      const symbols = list?.split(',').map((s) => s.trim()).filter(Boolean);
      return accountQueries.positions(request, { ...q, ...(symbols ? { symbols } : {}) });
    }),
  )
  .get('/account/my-trades', ({ query, request, set }) =>
    respond(set, () => accountQueries.myTrades(request, parseInput(myTradesQuery, query))),
  )
  .get('/account/ledger', ({ query, request, set }) => respond(set, () => accountQueries.ledger(request, parseInput(ledgerQuery, query))))
  .get('/account/leverage-markets', ({ query, request, set }) =>
    respond(set, () => accountQueries.leverageMarkets(request, parseInput(leverageMarketsQuery, query))),
  )
  .get('/account/leverages', ({ query, request, set }) =>
    respond(set, async () => {
      const { symbols: list, refresh, ...q } = parseInput(leveragesQuery, query);
      const symbols = list?.split(',').map((s) => s.trim()).filter(Boolean);
      if (symbols && symbols.length > 50) throw ContractError.of('BAD_REQUEST', 'symbols: at most 50');
      return accountQueries.leverages(request, { ...q, ...(symbols?.length ? { symbols } : {}), ...(refresh === 'true' ? { refresh: true } : {}) });
    }),
  )
  .get('/account/transfer-wallets', ({ query, request, set }) => respond(set, () => accountQueries.transferWallets(request, parseInput(accountQuery, query))))
  .get('/account/transfer-balances', ({ query, request, set }) =>
    respond(set, () => accountQueries.transferBalances(request, parseInput(transferBalancesQuery, query))),
  );
