/**
 * The host role `exchanges`: ccxt, for the exchanges the Rust server has no
 * connector for.
 *
 * - `POST /exchanges/<method>` calls one method of the ccxt provider
 *   (../market/provider.ts). The body is the request object of that method; an
 *   account method finds the keys in `config`. The answer is the contract
 *   object, `null` when there is none, or `{"error": …}` with the status of the
 *   contract error.
 * - `POST /exchanges/stream` answers one JSON object a line for as long as the
 *   parent reads: `{"type":"ticker","data":{…}}`. An error is the last line.
 *
 * Keys come in the body of a request and stay in the memory of this process.
 * They never appear in a URL or in the log.
 */

import type { SentOnceCommand } from '@profitmaker/types/unknown-outcome';
import ccxt from 'ccxt';

import { fromServerFactory } from '../market/adapter';
import { ContractError, sentOnceError, toContractError } from '../market/errors';
import { placeOnce } from '../market/placing';
import type { AccountRequest, MarketProvider, OrderRequest, StreamRequest } from '../market/provider';
import { ccxtProviderFactory } from '../providers/ccxtProvider';
import { cleanupCache } from '../services/ccxtCache';
import type { HostRole } from './role';

const CLEANUP_EVERY_MS = 10 * 60_000;

const MARKET_METHODS = ['marketInfo', 'ticker', 'orderBook', 'trades', 'candles', 'futuresStats'] as const;
const ACCOUNT_METHODS = [
  'balances', 'orders', 'positions', 'myTrades', 'ledger', 'leverageMarkets', 'leverages', 'setLeverage',
  'transferWallets', 'transferBalances', 'transfer', 'findOrder', 'cancelOrder',
] as const;

/** A lost answer to one of these leaves it open whether the exchange did it. */
const SENT_ONCE = new Map<string, SentOnceCommand>([['placeOrder', 'orders.place'], ['transfer', 'account.transfer']]);

/** One answer of a method. The parent sends a request of the shape that the method takes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Call = (request: any) => Promise<unknown>;

function callsOf(provider: MarketProvider): Map<string, Call> {
  const calls = new Map<string, Call>([
    ['symbols', (q: { exchange: string; market: Parameters<MarketProvider['symbols']>[1] }) => provider.symbols(q.exchange, q.market)],
    ['placeOrder', ({ order, ...account }: AccountRequest & { order: OrderRequest }) => placeOnce(provider, account, order)],
  ]);
  for (const name of MARKET_METHODS) {
    const call = provider[name]?.bind(provider) as Call | undefined;
    if (call) calls.set(name, call);
  }
  for (const name of ACCOUNT_METHODS) {
    const call = provider.account?.[name]?.bind(provider.account) as Call | undefined;
    if (call) calls.set(name, call);
  }
  return calls;
}

/** The parent writes `null` for a field without a value; ccxt takes only a missing one for that. */
const withoutNulls = (_key: string, value: unknown) => (value === null ? undefined : value);

const refuse = (error: ContractError) => Response.json({ error: error.body }, { status: error.status });

/** The updates of one stream, one line each, asked for as fast as the parent reads. */
function lines(provider: MarketProvider, request: StreamRequest, abort: AbortController): ReadableStream<Uint8Array> {
  if (!provider.stream) throw ContractError.of('NOT_SUPPORTED', `provider ${provider.id} has no streams`);
  const updates = provider.stream(request, abort.signal)[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  const line = (type: string, data: unknown) => encoder.encode(`${JSON.stringify({ type, data })}\n`);
  return new ReadableStream({
    async pull(controller) {
      let last: Uint8Array | undefined;
      try {
        const next = await updates.next();
        if (!next.done) {
          if (!abort.signal.aborted) controller.enqueue(line(next.value.type, next.value.data));
          return;
        }
      } catch (error) {
        last = line('error', toContractError(error, provider.id).body);
      }
      if (abort.signal.aborted) return;
      if (last) controller.enqueue(last);
      controller.close();
    },
    cancel() {
      abort.abort();
      // Waits for the update that is on its way, which may never come.
      void updates.return?.().catch(() => {});
    },
  });
}

export function exchangeRole(
  provider: MarketProvider = fromServerFactory(ccxtProviderFactory, { kind: 'builtin', allExchanges: () => ccxt.exchanges }),
): HostRole {
  const calls = callsOf(provider);
  const running = new Set<Promise<Response>>();
  const streams = new Set<AbortController>();
  let cleanup: ReturnType<typeof setInterval> | undefined;

  async function answer(request: Request, keepOpen: () => void): Promise<Response> {
    const path = new URL(request.url).pathname;
    const method = path.startsWith('/exchanges/') ? path.slice('/exchanges/'.length) : '';
    const call = calls.get(method);
    if (request.method !== 'POST' || (!call && method !== 'stream')) {
      return refuse(ContractError.of('NOT_SUPPORTED', `provider ${provider.id} has no ${method || 'such'} method`));
    }
    try {
      const body = JSON.parse(await request.text(), withoutNulls);
      if (call) return Response.json((await call(body)) ?? null);
      const abort = new AbortController();
      const stream = lines(provider, body, abort);
      streams.add(abort);
      abort.signal.addEventListener('abort', () => streams.delete(abort));
      request.signal.addEventListener('abort', () => abort.abort());
      keepOpen();
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
    } catch (error) {
      const command = SENT_ONCE.get(method);
      return refuse(command ? sentOnceError(error, command) : toContractError(error, provider.id));
    }
  }

  return {
    async start() {
      cleanup = setInterval(cleanupCache, CLEANUP_EVERY_MS);
    },
    handle(request, { keepOpen }) {
      const response = answer(request, keepOpen);
      running.add(response);
      void response.finally(() => running.delete(response));
      return response;
    },
    state: () => ({ modules: [], jobs: 0 }),
    survives(error) {
      // ccxt leaves promises of a closed socket behind. Ending here would lose the orders that are on their way.
      // The text of an error may hold a signed address, so only its kind is told.
      console.error(`[exchanges] nobody caught an error: ${error instanceof Error ? error.constructor.name : typeof error}`);
      return true;
    },
    async stop() {
      clearInterval(cleanup);
      for (const abort of streams) abort.abort();
      await Promise.allSettled(running);
    },
  };
}
