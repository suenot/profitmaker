import type { CommandInput, CommandOutput, Group, Market } from '@profitmaker/types/contract';
import type { DataClient } from '../data/client';
import type { Bus } from '../sync/bus';

/**
 * Orders from the terminal page (contract 1.4.0 commands orders.place,
 * orders.cancel, orders.cancelAll). Only a page signed in through SSO may
 * trade; the server refuses API tokens. After each call the account's own
 * orders and positions are read again at once, also after a failure, which
 * may hide an order the exchange took.
 */

export interface Trader {
  bus: Pick<Bus, 'query'>;
  data: Pick<DataClient, 'refreshAccount'>;
}

export async function placeOrder(t: Trader, input: CommandInput<'orders.place'>): Promise<CommandOutput<'orders.place'>> {
  try {
    return await t.bus.query('orders.place', input);
  } finally {
    t.data.refreshAccount(input.account_id);
  }
}

export async function cancelOrder(t: Trader, input: CommandInput<'orders.cancel'>): Promise<CommandOutput<'orders.cancel'>> {
  try {
    return await t.bus.query('orders.cancel', input);
  } finally {
    t.data.refreshAccount(input.account_id);
  }
}

export async function cancelAllOrders(t: Trader, input: CommandInput<'orders.cancelAll'>): Promise<CommandOutput<'orders.cancelAll'>> {
  try {
    return await t.bus.query('orders.cancelAll', input);
  } finally {
    t.data.refreshAccount(input.account_id);
  }
}

/** What a group lacks before a widget may trade for it. */
export type TradeBlock = 'account' | 'instrument';

/** The notice a trading widget shows for each block. */
export const TRADE_BLOCK_NOTICE: Readonly<Record<TradeBlock, { title: string; hint: string }>> = {
  account: { title: 'No account selected', hint: 'Pick an account in the group selector to trade, cancel or close' },
  instrument: { title: 'No instrument selected', hint: 'Pick an exchange, market and pair in the group selector to trade, cancel or close' },
};

/** The account and instrument an order of a widget goes to. */
export interface TradeTarget {
  account_id: string;
  exchange: string;
  market: Market;
  symbol: string;
}

/**
 * Where a widget may trade for its group, or why not. Orders go only to the
 * group's own account and instrument, never to an instrument a widget shows
 * for want of one (#208).
 */
export function tradeTarget(g: Group | undefined): { target: TradeTarget } | { block: TradeBlock } {
  if (!g?.account) return { block: 'account' };
  if (!g.exchange || !g.market || !g.trading_pair) return { block: 'instrument' };
  return { target: { account_id: g.account, exchange: g.exchange, market: g.market as Market, symbol: g.trading_pair } };
}
