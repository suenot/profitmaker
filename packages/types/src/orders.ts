// Types for trading orders system

export type OrderType = 'market' | 'limit' | 'stop_loss' | 'take_profit' | 'stop_limit' | 'trailing_stop';
export type OrderSide = 'buy' | 'sell';
export type OrderStatus = 'pending' | 'open' | 'closed' | 'canceled' | 'expired' | 'rejected' | 'filled' | 'partially_filled';
export type TimeInForce = 'GTC' | 'IOC' | 'FOK' | 'DAY';

export interface OrderFormData {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  amount: number;
  price?: number; // Required for limit orders
  stopPrice?: number; // Required for stop orders
  takeProfitPrice?: number; // For take profit orders
  stopLossPrice?: number; // For stop loss orders
  timeInForce?: TimeInForce;
  reduceOnly?: boolean; // For futures positions
  postOnly?: boolean; // Maker-only orders
  clientOrderId?: string;
}

export interface PlaceOrderRequest extends OrderFormData {
  exchange: string;
  accountId: string;
  market: string; // spot, futures, margin
}

export interface OrderValidationError {
  field: keyof OrderFormData;
  message: string;
}

export interface OrderEstimate {
  estimatedCost: number;
  commission: number;
  commissionCurrency: string;
  available: number;
  maxAmount: number;
  minAmount: number;
  priceStep: number;
  amountStep: number;
}

export interface PlaceOrderResponse {
  success: boolean;
  /**
   * Non-fatal problems that occurred after the entry order was accepted —
   * most importantly an attached stop-loss that failed to place. The entry
   * succeeded, so this is not an error, but it must never be silent.
   */
  warnings?: string[];
  orderId?: string;
  error?: string;
  order?: {
    id: string;
    clientOrderId?: string;
    symbol: string;
    side: OrderSide;
    type: OrderType;
    amount: number;
    price?: number;
    status: OrderStatus;
    timestamp: number;
    info?: any; // Raw exchange response
  };
}

// Stop Loss and Take Profit specific types
export interface StopLossConfig {
  enabled: boolean;
  price?: number;
  percentage?: number; // Stop loss as percentage from entry price
  trailing?: boolean;
  trailingAmount?: number;
}

export interface TakeProfitConfig {
  enabled: boolean;
  price?: number;
  percentage?: number; // Take profit as percentage from entry price
}

export interface AdvancedOrderOptions {
  stopLoss?: StopLossConfig;
  takeProfit?: TakeProfitConfig;
  icebergQty?: number; // For iceberg orders
  quoteOrderQty?: number; // For quote-based orders
}

// Market-specific constraints
export interface MarketConstraints {
  minNotional: number; // Minimum order value
  minQty: number; // Minimum quantity
  maxQty: number; // Maximum quantity
  stepSize: number; // Quantity step size
  tickSize: number; // Price step size
  maxPrice: number; // Maximum price
  minPrice: number; // Minimum price
}

/**
 * Balances needed to validate BOTH sides of an order. A buy spends quote
 * (e.g. USDT), a sell spends base (e.g. BTC) — checking a sell against the
 * quote balance blocks sells you can cover and admits sells you cannot.
 */
export interface OrderBalances {
  /** Quote-currency available: the spend budget for a BUY. */
  available: number;
  /** Quote currency code (e.g. "USDT"). */
  currency: string;
  /** Base-currency available: the sellable holding for a SELL. */
  baseAvailable?: number;
  /** Base currency code (e.g. "BTC"). */
  baseCurrency?: string;
}

// Order form validation rules
export interface OrderValidationRules {
  symbol: MarketConstraints;
  balance: OrderBalances;
  /**
   * True once the account balance has actually been fetched. Distinguishes a real
   * zero balance (block on insufficient funds) from the pre-load window where
   * available is still 0 because nothing has been fetched yet (don't block).
   */
  balanceLoaded?: boolean;
  /**
   * Live reference price (from the ticker) used to estimate market-order cost and
   * the max affordable amount. Preferred over MarketConstraints.maxPrice (a hard
   * cap, not a market price). Optional: undefined until the first ticker arrives.
   */
  marketPrice?: number;
  /** Taker fee rate as a fraction (e.g. 0.001 = 0.1%). Falls back to a default when unknown. */
  takerFeeRate?: number;
  leverage?: number; // For futures
  marginMode?: 'isolated' | 'cross'; // For futures
} 