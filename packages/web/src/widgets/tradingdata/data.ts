import type { ExchangeAccount, MyTrade, Order, Position } from '@profitmaker/types/contract';
import { createAccountReads } from '../../account/reads';
import { WALLETS } from '../../portfolio/holdings';
import type { Bus } from '../../sync/bus';

/** Orders and fills are read in the spot and the derivatives wallet of each account; positions in the derivatives one. */
export const ORDER_SCOPES = WALLETS.filter((w) => w.kind !== 'funding');
export const POSITION_SCOPES = WALLETS.filter((w) => w.kind === 'derivatives');
/** Recent orders asked for per wallet when closed ones are shown. */
export const ORDERS_LIMIT = 100;

export interface TradingDataDeps {
  bus: Pick<Bus, 'query'>;
  owner: () => string | null;
  accounts: () => readonly ExchangeAccount[];
  showClosedOrders: () => boolean;
  tradesLimit: () => number;
}

/** The three reads of User Trading Data, each made when its tab shows (`account/reads.ts`). */
export function createTradingData(deps: TradingDataDeps) {
  const base = { owner: deps.owner, accounts: deps.accounts };
  const orders = createAccountReads<Order>({
    ...base,
    scopes: ORDER_SCOPES,
    query: () => (deps.showClosedOrders() ? 'all' : 'open'),
    read: async (account, scope) => {
      const all = deps.showClosedOrders();
      const r = await deps.bus.query('account.orders', {
        account_id: account.id,
        exchange: account.exchange,
        market: scope.market,
        status: all ? 'all' : 'open',
        ...(all ? { limit: ORDERS_LIMIT } : {}),
      });
      return r.orders;
    },
    idOf: (o) => JSON.stringify([o.market, o.symbol, o.id]),
  });
  const positions = createAccountReads<Position>({
    ...base,
    scopes: POSITION_SCOPES,
    read: async (account, scope) => (await deps.bus.query('account.positions', { account_id: account.id, exchange: account.exchange, market: scope.market })).positions,
    idOf: (p) => JSON.stringify([p.market, p.symbol, p.side]),
  });
  const trades = createAccountReads<MyTrade>({
    ...base,
    scopes: ORDER_SCOPES,
    query: () => String(deps.tradesLimit()),
    read: async (account, scope) =>
      (await deps.bus.query('account.myTrades', { account_id: account.id, exchange: account.exchange, market: scope.market, limit: deps.tradesLimit() })).trades,
    idOf: (t) => JSON.stringify([t.market, t.symbol, t.id]),
  });
  return { orders, positions, trades };
}

export type TradingData = ReturnType<typeof createTradingData>;

/** The account may place and cancel orders: not read-only, not a read share. */
export const canTrade = (a: ExchangeAccount) => !a.read_only && a.access_level !== 'read';
