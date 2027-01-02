/**
 * The calls of a market provider (../market/provider.ts) for the parent of the
 * host.
 *
 * - A method takes the request object of the provider as JSON; an account
 *   method finds the keys in `config`. The answer is the contract object,
 *   `null` when there is none, or `{"error": …}` with the status of the
 *   contract error.
 * - The method `stream` answers one JSON object a line for as long as the
 *   parent reads: `{"type":"ticker","data":{…}}`. An error is the last line.
 *
 * Keys come in the body of a request and stay in the memory of this process.
 * They never appear in a URL or in the log.
 */

import type { SentOnceCommand } from '@profitmaker/types/unknown-outcome';

import { ContractError, sentOnceError, toContractError } from '../market/errors';
import { placeOnce } from '../market/placing';
import type { AccountRequest, MarketProvider, OrderRequest, StreamRequest } from '../market/provider';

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

function callOf(provider: MarketProvider, method: string): Call | undefined {
  if (method === 'symbols') {
    return (q: { exchange: string; market: Parameters<MarketProvider['symbols']>[1] }) => provider.symbols(q.exchange, q.market);
  }
  if (method === 'placeOrder') {
    return ({ order, ...account }: AccountRequest & { order: OrderRequest }) => placeOnce(provider, account, order);
  }
  const ofMarket = MARKET_METHODS.find((name) => name === method);
  if (ofMarket) return provider[ofMarket]?.bind(provider);
  const ofAccount = ACCOUNT_METHODS.find((name) => name === method);
  return ofAccount && provider.account?.[ofAccount]?.bind(provider.account);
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
      abort.abort();
    },
    cancel() {
      abort.abort();
      // Waits for the update that is on its way, which may never come.
      void updates.return?.().catch(() => {});
    },
  });
}

export class ProviderCalls {
  private readonly running = new Set<Promise<Response>>();
  private readonly streams = new Set<AbortController>();

  /** `providerOf` finds the provider that the fields `provider` and `module` of a request name, or throws. */
  constructor(private readonly providerOf: (id: unknown, moduleId: unknown) => MarketProvider) {}

  /** Calls one method. `keepOpen` lets the answer be silent for as long as it likes. */
  answer(method: string, request: Request, keepOpen: () => void): Promise<Response> {
    const response = this.call(method, request, keepOpen);
    this.running.add(response);
    void response.finally(() => this.running.delete(response));
    return response;
  }

  /** Ends the streams and waits for the answers that are on their way. */
  async stop(): Promise<void> {
    for (const abort of this.streams) abort.abort();
    await Promise.allSettled(this.running);
  }

  private async call(method: string, request: Request, keepOpen: () => void): Promise<Response> {
    let provider: MarketProvider | undefined;
    try {
      const { provider: id, module: moduleId, ...query } = JSON.parse(await request.text(), withoutNulls);
      provider = this.providerOf(id, moduleId);
      if (method === 'stream') return this.stream(provider, query, request.signal, keepOpen);
      const call = callOf(provider, method);
      if (!call) throw ContractError.of('NOT_SUPPORTED', `provider ${provider.id} has no ${method || 'such'} method`);
      return Response.json((await call(query)) ?? null);
    } catch (error) {
      const command = SENT_ONCE.get(method);
      return refuse(command ? sentOnceError(error, command) : toContractError(error, provider?.id));
    }
  }

  private stream(provider: MarketProvider, query: StreamRequest, unread: AbortSignal, keepOpen: () => void): Response {
    const abort = new AbortController();
    const stream = lines(provider, query, abort);
    this.streams.add(abort);
    abort.signal.addEventListener('abort', () => this.streams.delete(abort));
    unread.addEventListener('abort', () => abort.abort());
    keepOpen();
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
  }
}
