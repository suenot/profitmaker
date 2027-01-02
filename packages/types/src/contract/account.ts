import { z } from 'zod';
import { exchangeIdSchema, instrumentSchema, marketSchema, sideSchema, symbolSchema } from './common';
import { tsPrecisionSchema, tsUsSchema } from './time';

export const accountIdSchema = z.string().min(1).describe('Id of the exchange account: a central accounts credential id, or <source>:<id> for another key source (keychain:... since 1.10.0, env:... and db:... since 1.20.0, keybook:... since 1.21.0).');

export const exchangeAccountSchema = z
  .object({
    id: accountIdSchema,
    exchange: exchangeIdSchema,
    label: z.string().nullable().describe('The name the user gave the account; null when none.'),
    read_only: z.boolean().describe('The keys can only read: no trading through this account.'),
    access_level: z.enum(['read', 'trade']).nullable().describe("The caller's access through a share; null when not reported."),
    shared: z.boolean().describe('Another user shared the account with the caller.'),
    source: z.string().optional().describe('Where its keys live: auth (MarketMaker account, the default), keychain (the OS keychain of a local install) (1.10.0), env (settings of the server, read only), db (the database of the server) (1.20.0) or keybook (the KeyBook vault of the owner of a local install) (1.21.0).'),
    key_suffix: z.string().max(8).optional().describe('Last characters of the API key, to tell keys apart; own accounts only, absent when not reported (1.12.0).'),
    has_read_key: z.boolean().optional().describe('A separate read-only key is kept for the people the account is shared with (1.12.0).'),
    has_sub_account: z.boolean().optional().describe('The name of a sub-account is kept with the keys, never the name itself; absent when the source cannot tell without opening them, for accounts in the settings of the server, which are not edited here, and for accounts another user shared (1.32.0).'),
    created_ts_us: tsUsSchema.optional().describe('When the account was added (1.12.0).'),
    attended: z.boolean().optional().describe('A person confirms the use of its keys, so the server keeps no orders for it: conditional.create is refused, orders the exchange keeps work (1.21.0).'),
    sandbox: z.boolean().optional().describe('The account trades on the trading sandbox (sandbox.marketmaker.cc) with virtual money; absent for live accounts or when the source cannot tell (1.33.0).'),
  })
  .meta({ id: 'ExchangeAccount', description: 'An exchange account the caller can use: metadata only, never key material.' });
export type ExchangeAccount = z.infer<typeof exchangeAccountSchema>;

export const exchangeAccountsSchema = z
  .object({
    accounts: z.array(exchangeAccountSchema),
    unavailable: z
      .array(z.object({ source: z.string(), label: z.string(), message: z.string().describe('What to do about it, for the user.') }))
      .optional()
      .describe('Key sources whose accounts could not be read now, such as a locked KeyBook; absent when all were (1.21.0).'),
  })
  .meta({ id: 'ExchangeAccounts', description: "The caller's exchange accounts: central ones (own and shared) with an SSO sign-in, keychain and KeyBook ones on a local install, and those this server keeps for the caller." });
export type ExchangeAccounts = z.infer<typeof exchangeAccountsSchema>;

export const accountGrantSchema = z
  .object({
    id: z.string().min(1),
    email: z.string().nullable().describe('Who has the access; null when not reported.'),
    access_level: z.enum(['read', 'trade']),
    created_ts_us: tsUsSchema.optional(),
  })
  .meta({ id: 'AccountGrant', description: "Another user's access to an exchange account of the caller (1.12.0)." });
export type AccountGrant = z.infer<typeof accountGrantSchema>;
const nullableNumber = z.number().nullable();

export const balanceSchema = z
  .object({
    currency: z.string().min(1),
    free: nullableNumber.describe('Available to trade or withdraw.'),
    used: nullableNumber.describe('Locked in orders or positions.'),
    total: nullableNumber,
    borrowed: nullableNumber.optional().describe('Borrowed principal on a margin wallet; absent outside margin (1.35.0).'),
    interest: nullableNumber.optional().describe('Unpaid borrow interest on a margin wallet; absent outside margin (1.35.0).'),
  })
  .meta({ id: 'Balance', description: 'Balance of one currency. null: the exchange did not report the value.' });
export type Balance = z.infer<typeof balanceSchema>;

export const isolatedMarginPairSchema = z
  .object({
    symbol: symbolSchema,
    balances: z.array(balanceSchema).describe('Base and quote balances of this isolated pair, including free, used, borrowed and interest.'),
  })
  .meta({ id: 'IsolatedMarginPair', description: 'Balances of one isolated margin trading pair (1.35.0).' });
export type IsolatedMarginPair = z.infer<typeof isolatedMarginPairSchema>;

export const balancesSchema = z
  .object({
    account_id: accountIdSchema,
    exchange: exchangeIdSchema,
    wallet: z.string().nullable().describe('Wallet the balances belong to (spot, funding, futures, isolated...), null for the default.'),
    symbol: symbolSchema.nullable().optional().describe('Trading pair when reading one isolated margin wallet; absent otherwise (1.35.0).'),
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
    balances: z.array(balanceSchema).describe('Non-zero balances, sorted by currency. For wallet: "isolated" with a symbol, the balances of that pair.'),
    pairs: z.array(isolatedMarginPairSchema).optional().describe('Per-pair balances when reading wallet: "isolated" (1.35.0).'),
  })
  .meta({ id: 'Balances', description: 'Balances of one account wallet.' });
export type Balances = z.infer<typeof balancesSchema>;

export const feeSchema = z
  .object({
    currency: z.string(),
    cost: z.number(),
    rate: z.number().nullable().optional(),
  })
  .meta({ id: 'Fee' });
export type Fee = z.infer<typeof feeSchema>;

export const orderStatusSchema = z.enum(['open', 'closed', 'canceled', 'expired', 'rejected']).meta({
  id: 'OrderStatus',
  description: 'open: resting or partly filled; closed: fully filled.',
});
export type OrderStatus = z.infer<typeof orderStatusSchema>;

export const orderSchema = instrumentSchema
  .extend({
    id: z.string().min(1),
    client_order_id: z.string().nullable(),
    type: z.string().describe('Order type as the exchange names it: limit, market, stop_limit...'),
    side: sideSchema,
    status: orderStatusSchema,
    price: nullableNumber.describe('Limit price, null for a market order.'),
    trigger_price: nullableNumber.optional().describe('A trigger order: the level it waits for on the exchange.'),
    take_profit_price: nullableNumber.optional().describe('Take profit the exchange attached to this entry (1.9.0).'),
    stop_loss_price: nullableNumber.optional().describe('Stop loss the exchange attached to this entry (1.9.0).'),
    average: nullableNumber.describe('Average fill price.'),
    amount: z.number().nonnegative(),
    filled: z.number().nonnegative(),
    remaining: nullableNumber,
    cost: nullableNumber.describe('Filled amount times average price, in the quote currency.'),
    reduce_only: z.boolean().nullable().optional(),
    post_only: z.boolean().nullable().optional(),
    time_in_force: z.string().nullable().optional(),
    fee: feeSchema.nullable(),
    ts_us: tsUsSchema.describe('When the order was placed.'),
    ts_precision: tsPrecisionSchema,
    updated_ts_us: tsUsSchema.nullable().optional().describe('Last trade or status change.'),
  })
  .meta({ id: 'Order' });
export type Order = z.infer<typeof orderSchema>;

export const ordersSchema = z
  .object({ account_id: accountIdSchema, orders: z.array(orderSchema).describe('Orders, oldest first.') })
  .meta({ id: 'Orders' });
export type Orders = z.infer<typeof ordersSchema>;

export const positionSchema = instrumentSchema
  .extend({
    side: z.enum(['long', 'short']),
    contracts: z.number().nonnegative(),
    contract_size: nullableNumber,
    entry_price: nullableNumber,
    mark_price: nullableNumber,
    liquidation_price: nullableNumber,
    notional: nullableNumber.describe('Position value in the settle currency.'),
    unrealized_pnl: nullableNumber,
    realized_pnl: nullableNumber.optional(),
    leverage: nullableNumber,
    margin_mode: z.enum(['cross', 'isolated']).nullable(),
    collateral: nullableNumber.optional(),
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
  })
  .meta({ id: 'Position', description: 'Open derivatives position.' });
export type Position = z.infer<typeof positionSchema>;

export const positionsSchema = z
  .object({ account_id: accountIdSchema, positions: z.array(positionSchema) })
  .meta({ id: 'Positions' });
export type Positions = z.infer<typeof positionsSchema>;

export const myTradeSchema = instrumentSchema
  .extend({
    id: z.string().min(1),
    order_id: z.string().nullable(),
    side: sideSchema,
    price: z.number(),
    amount: z.number().nonnegative(),
    cost: nullableNumber,
    fee: feeSchema.nullable(),
    taker_or_maker: z.enum(['taker', 'maker']).nullable(),
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
  })
  .meta({ id: 'MyTrade', description: 'One fill of an own order.' });
export type MyTrade = z.infer<typeof myTradeSchema>;

export const myTradesSchema = z
  .object({ account_id: accountIdSchema, trades: z.array(myTradeSchema).describe('Fills, oldest first.') })
  .meta({ id: 'MyTrades' });
export type MyTrades = z.infer<typeof myTradesSchema>;

export const ledgerDirectionSchema = z.enum(['in', 'out']).meta({ id: 'LedgerDirection' });

export const ledgerEntrySchema = z
  .object({
    id: z.string().min(1),
    type: z.string().describe('Kind of movement as the exchange names it: deposit, withdrawal, transfer, trade, fee, rebate, funding...'),
    direction: ledgerDirectionSchema.nullable().describe('in: credited, out: debited; null when the exchange did not say.'),
    currency: z.string().min(1),
    amount: z.number().nonnegative().describe('Size of the movement; direction gives its sign.'),
    balance_after: nullableNumber.describe('Balance of the currency after the movement, when the exchange reports it.'),
    fee: feeSchema.nullable(),
    status: z.string().nullable().describe('ok, pending, canceled... as the exchange reports it.'),
    reference_id: z.string().nullable().describe('Id of the order, trade or transfer behind the movement.'),
    wallet: z.string().nullable().describe('Wallet the movement belongs to, as the exchange names it.'),
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
  })
  .meta({ id: 'LedgerEntry', description: 'One balance movement of an account.' });
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

export const ledgerSchema = z
  .object({
    account_id: accountIdSchema,
    exchange: exchangeIdSchema,
    entries: z.array(ledgerEntrySchema).describe('Movements, oldest first.'),
  })
  .meta({ id: 'Ledger', description: 'Balance movements of one account: deposits, withdrawals, transfers, trades, fees.' });
export type Ledger = z.infer<typeof ledgerSchema>;

export const leverageMarketSchema = z
  .object({
    symbol: symbolSchema,
    market_type: z.enum(['swap', 'future']),
    min_leverage: nullableNumber,
    max_leverage: nullableNumber,
  })
  .meta({ id: 'LeverageMarket', description: 'Leverage bounds the exchange publishes for one derivatives pair.' });
export type LeverageMarket = z.infer<typeof leverageMarketSchema>;

export const leverageMarketsSchema = z
  .object({ account_id: accountIdSchema, exchange: exchangeIdSchema, markets: z.array(leverageMarketSchema) })
  .meta({ id: 'LeverageMarkets' });
export type LeverageMarkets = z.infer<typeof leverageMarketsSchema>;

export const leverageSettingSchema = z
  .object({
    symbol: symbolSchema,
    leverage: nullableNumber.describe('Leverage of a one-way account; null in hedge mode.'),
    long_leverage: nullableNumber,
    short_leverage: nullableNumber,
    margin_mode: z.enum(['cross', 'isolated']).nullable(),
    source: z.enum(['fetchLeverages', 'fetchLeverage', 'position']).describe('Where the value came from: a batch read, a per-pair read, or an open position.'),
  })
  .meta({ id: 'LeverageSetting', description: 'The leverage an account has set for one pair.' });
export type LeverageSetting = z.infer<typeof leverageSettingSchema>;

export const leveragesSchema = z
  .object({ account_id: accountIdSchema, exchange: exchangeIdSchema, leverages: z.array(leverageSettingSchema) })
  .meta({ id: 'Leverages' });
export type Leverages = z.infer<typeof leveragesSchema>;

export const leverageResultSchema = z
  .object({
    symbol: symbolSchema,
    leverage: z.number().nonnegative().describe('The leverage asked for (0 when "max" found no published cap).'),
    success: z.boolean(),
    unchanged: z.boolean().describe('The exchange said the pair already had this leverage.'),
    message: z.string(),
  })
  .meta({ id: 'LeverageResult' });
export type LeverageResult = z.infer<typeof leverageResultSchema>;

export const leverageResultsSchema = z
  .object({ account_id: accountIdSchema, results: z.array(leverageResultSchema) })
  .meta({ id: 'LeverageResults' });
export type LeverageResults = z.infer<typeof leverageResultsSchema>;

export const transferWalletSchema = z
  .object({
    id: z.string().min(1).describe('The wallet as the exchange names it for a transfer (spot, funding, linear, isolated...).'),
    label: z.string(),
    needs_symbol: z.boolean().optional().describe('True when this wallet is per-pair (isolated margin) and needs a trading pair symbol (1.35.0).'),
  })
  .meta({ id: 'TransferWallet' });
export type TransferWallet = z.infer<typeof transferWalletSchema>;

export const transferWalletsSchema = z
  .object({
    account_id: accountIdSchema,
    exchange: exchangeIdSchema,
    supported: z.boolean().describe('The exchange moves funds between its own wallets through this provider.'),
    wallets: z.array(transferWalletSchema),
  })
  .meta({ id: 'TransferWallets' });
export type TransferWallets = z.infer<typeof transferWalletsSchema>;

export const transferBalancesSchema = z
  .object({
    account_id: accountIdSchema,
    wallet: z.string().min(1),
    symbol: symbolSchema.optional().describe('Trading pair when wallet is "isolated" (1.35.0).'),
    balances: z.array(z.object({ currency: z.string().min(1), free: z.number().nonnegative() })).describe('Free amounts, zero ones left out.'),
  })
  .meta({ id: 'TransferBalances' });
export type TransferBalances = z.infer<typeof transferBalancesSchema>;

export const transferSchema = z
  .object({
    id: z.string().nullable(),
    status: z.string().nullable().describe('ok, pending or failed, as the exchange reports it.'),
    currency: z.string().min(1),
    amount: z.number().positive(),
    from: z.string().min(1),
    to: z.string().min(1),
    symbol: symbolSchema.optional().describe('Trading pair when moving into or out of isolated margin (1.35.0).'),
    ts_us: tsUsSchema.nullable(),
  })
  .meta({ id: 'Transfer', description: 'A move of funds between two wallets of one exchange account.' });
export type Transfer = z.infer<typeof transferSchema>;

export const transferResultSchema = z.object({ account_id: accountIdSchema, transfer: transferSchema }).meta({ id: 'TransferResult' });
export type TransferResult = z.infer<typeof transferResultSchema>;

/** Market filter shared by the account endpoints. */
export const accountScopeSchema = z
  .object({
    account_id: accountIdSchema,
    exchange: exchangeIdSchema,
    market: marketSchema.optional(),
  })
  .meta({ id: 'AccountScope' });
export type AccountScope = z.infer<typeof accountScopeSchema>;
