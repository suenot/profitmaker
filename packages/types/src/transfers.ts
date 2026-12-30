/**
 * Moving funds between the accounts of one exchange (#49): spot, funding,
 * margin, futures and the like. Not a withdrawal: the money never leaves the
 * exchange, it only changes the wallet it sits in.
 */

/** One wallet of an exchange that funds can move between. */
export interface TransferAccount {
  /** ccxt account key passed to transfer(), e.g. 'spot', 'funding', 'linear'. */
  id: string;
  /** Name shown to people, e.g. 'USDT-margined futures'. */
  label: string;
  /** True for per-pair wallets (isolated margin) that require a trading pair symbol. */
  needsSymbol?: boolean;
}

export interface TransferAccounts {
  /** The exchange can move funds between its own wallets through this provider. */
  supported: boolean;
  /** Wallets, one per real exchange wallet (ccxt aliases are folded). */
  accounts: TransferAccount[];
}

export interface TransferRequest {
  /** Unified currency code, e.g. 'USDT'. */
  code: string;
  amount: number;
  /** TransferAccount.id of the source wallet. */
  fromAccount: string;
  /** TransferAccount.id of the target wallet. */
  toAccount: string;
  /** Trading pair (e.g. 'BTC/USDT') when moving into or out of isolated margin. */
  symbol?: string;
}

export interface TransferResult {
  /** Exchange-side transfer id when the exchange returns one. */
  id?: string;
  /** Exchange status as ccxt reports it ('ok', 'pending', 'failed'), when known. */
  status?: string;
  code: string;
  amount: number;
  fromAccount: string;
  toAccount: string;
  /** Trading pair when moving into or out of isolated margin. */
  symbol?: string;
  /** When the exchange recorded it, integer microseconds; absent when not reported. */
  timestampUs?: number;
}

/** Free amount per currency code in one wallet; zero balances are left out. */
export type TransferBalances = Record<string, number>;
