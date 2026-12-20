import { z } from 'zod';
import { exchangeIdSchema, instrumentSchema, marketSchema, sideSchema } from './common';
import { tsPrecisionSchema, tsUsSchema } from './time';

const accountIdSchema = z.string().min(1).describe('Id of the exchange account (central accounts credential id).');

export const exchangeAccountSchema = z
  .object({
    id: accountIdSchema,
    exchange: exchangeIdSchema,
    label: z.string().nullable().describe('The name the user gave the account; null when none.'),
    read_only: z.boolean().describe('The keys can only read: no trading through this account.'),
    access_level: z.enum(['read', 'trade']).nullable().describe("The caller's access through a share; null when not reported."),
    shared: z.boolean().describe('Another user shared the account with the caller.'),
  })
  .meta({ id: 'ExchangeAccount', description: 'A central exchange account the caller can use: metadata only, never key material.' });
export type ExchangeAccount = z.infer<typeof exchangeAccountSchema>;

export const exchangeAccountsSchema = z
  .object({ accounts: z.array(exchangeAccountSchema) })
  .meta({ id: 'ExchangeAccounts', description: "The caller's own and shared central exchange accounts. Empty without an SSO sign-in." });
export type ExchangeAccounts = z.infer<typeof exchangeAccountsSchema>;
const nullableNumber = z.number().nullable();

export const balanceSchema = z
  .object({
    currency: z.string().min(1),
    free: nullableNumber.describe('Available to trade or withdraw.'),
    used: nullableNumber.describe('Locked in orders or positions.'),
    total: nullableNumber,
  })
  .meta({ id: 'Balance', description: 'Balance of one currency. null: the exchange did not report the value.' });
export type Balance = z.infer<typeof balanceSchema>;

export const balancesSchema = z
  .object({
    account_id: accountIdSchema,
    exchange: exchangeIdSchema,
    wallet: z.string().nullable().describe('Wallet the balances belong to (spot, funding, futures...), null for the default.'),
    ts_us: tsUsSchema,
    ts_precision: tsPrecisionSchema,
    balances: z.array(balanceSchema).describe('Non-zero balances, sorted by currency.'),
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
    trigger_price: nullableNumber.optional(),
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

/** Market filter shared by the account endpoints. */
export const accountScopeSchema = z
  .object({
    account_id: accountIdSchema,
    exchange: exchangeIdSchema,
    market: marketSchema.optional(),
  })
  .meta({ id: 'AccountScope' });
export type AccountScope = z.infer<typeof accountScopeSchema>;
