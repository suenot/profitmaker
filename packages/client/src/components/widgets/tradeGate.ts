/** The fields of a group that an order needs. */
export interface TradeTarget {
  account?: string | null;
  exchange?: string | null;
  market?: string | null;
  tradingPair?: string | null;
}

/** What a group lacks before a widget may trade for it. */
export type TradeBlock = 'account' | 'instrument';

/** The notice a trading widget shows for each block. */
export const TRADE_BLOCK_NOTICE: Record<TradeBlock, { title: string; hint: string }> = {
  account: { title: 'No account selected', hint: 'Pick an account in the group selector to trade, cancel or close' },
  instrument: { title: 'No instrument selected', hint: 'Pick an exchange, market and pair in the group selector to trade, cancel or close' },
};

/**
 * Why a widget may not trade for `group`, or null when it may. Orders go only
 * to the group's own account and instrument. The defaults a widget shows market
 * data for when the group has none (BTC/USDT on Binance spot) are never an
 * order target (#208).
 */
export function tradeBlock(group: TradeTarget | undefined): TradeBlock | null {
  if (!group?.account) return 'account';
  if (!group.exchange || !group.market || !group.tradingPair) return 'instrument';
  return null;
}
