import { describe, expect, it } from 'vitest';
import type { Balances, MarketInfo } from '@profitmaker/types/contract';
import { legacyOrderFormConfig, readOrderFormConfig } from './config';
import { amountForShare, borrowEstimate, estimate, fundsCheck, fundsOf, livePrice, prepare, rulesOf, sideCheck, validate, valueOf, type OrderDraft } from './model';
import { ASSUMED_TAKER_FEE } from '../../trading/orderMath';
import { FIRST_STEPS } from '../../trading/steps';

const SPOT: MarketInfo = {
  exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT', settle: null, active: true, contract: false, linear: null,
  contract_size: null, expiry_ts_us: null, price_step: 0.01, amount_step: 0.00001, min_amount: 0.00001, max_amount: 9000, min_cost: 5, min_price: 0.01, max_price: 1_000_000,
};
const spot = rulesOf(SPOT);
const swap = rulesOf({ ...SPOT, market: 'futures', symbol: 'BTC/USDT:USDT', settle: 'USDT', contract: true, linear: true, contract_size: 0.001, amount_step: 1, min_amount: 1, min_cost: null });
const d = (o: Partial<OrderDraft>): OrderDraft => ({ type: 'market', amount: undefined, price: undefined, ...o });
const funds = (quote: number | null, base: number | null) => ({ quote, base, quoteCurrency: 'USDT' });

describe('rules', () => {
  it('reads market.info with unusable values as null and finds inverse contracts', () => {
    expect(rulesOf({ ...SPOT, min_cost: 0, max_amount: null })).toMatchObject({ minCost: null, maxAmount: null, contract: false, inverse: false });
    expect(rulesOf({ ...SPOT, contract: true, settle: 'BTC', linear: false }).inverse).toBe(true);
    expect(swap).toMatchObject({ contract: true, inverse: false, contractSize: 0.001, settle: 'USDT' });
  });

  it('takes the last trade for the live price, else the middle of the book', () => {
    const t = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', ts_us: 1, ts_precision: 'ms', bid: 99, ask: 101, last: null } as never;
    expect(livePrice(t)).toBe(100);
    expect(livePrice({ ...(t as object), last: 100.5 } as never)).toBe(100.5);
    expect(livePrice({ ...(t as object), bid: null } as never)).toBeNull();
    expect(livePrice(null)).toBeNull();
  });

  it('values spot, linear and inverse orders in quote', () => {
    expect(valueOf(0.5, 100, spot)).toBe(50);
    expect(valueOf(10, 100, swap)).toBe(1);
    // One rounding of the whole product.
    expect(valueOf(0.123456, 100_000, swap)).toBe(12.3456);
    expect(valueOf(10, 100, { ...swap, inverse: true, contractSize: 100 })).toBe(1000);
    expect(valueOf(10, 100, { ...swap, contractSize: null })).toBeNull();
  });

  it('reads free balances: a currency left out is zero, derivatives use the margin currency', () => {
    const b = { balances: [{ currency: 'USDT', free: 250, used: 0, total: 250 }] } as unknown as Balances;
    expect(fundsOf(b, spot)).toEqual({ quote: 250, base: 0, quoteCurrency: 'USDT' });
    expect(fundsOf(b, swap)).toEqual({ quote: 250, base: null, quoteCurrency: 'USDT' });
    expect(fundsOf(null, spot)).toEqual({ quote: null, base: null, quoteCurrency: 'USDT' });
  });

  it('reads margin modes, loans, borrowed and interest for isolated margin (#497)', () => {
    const margin = rulesOf({ ...SPOT, market: 'margin', margin_modes: ['cross', 'isolated'], margin_loans: ['none', 'borrow', 'repay'] });
    expect(margin.marginModes).toEqual(['cross', 'isolated']);
    expect(margin.marginLoans).toEqual(['none', 'borrow', 'repay']);
    const iso = {
      wallet: 'isolated',
      symbol: 'BTC/USDT',
      balances: [
        { currency: 'BTC', free: 0.2, used: 0.05, total: 0.25, borrowed: 0.1, interest: 0.002 },
        { currency: 'USDT', free: 50, used: 0, total: 50, borrowed: 0, interest: 0 },
      ],
    } as unknown as Balances;
    expect(fundsOf(iso, margin)).toEqual({
      quote: 50,
      base: 0.2,
      quoteCurrency: 'USDT',
      quoteBorrowed: 0,
      quoteInterest: 0,
      baseBorrowed: 0.1,
      baseInterest: 0.002,
    });
    expect(sideCheck('buy', d({ amount: 1 }), margin, 100, fundsOf(iso, margin))).toEqual({
      level: 'block',
      message: 'Not enough USDT: the buy needs 100, 50 available',
    });
    expect(sideCheck('buy', d({ amount: 1 }), margin, 100, fundsOf(iso, margin), undefined, 'borrow')).toBeNull();

    const unknownDebt = {
      wallet: 'isolated',
      symbol: 'BTC/USDT',
      balances: [{ currency: 'BTC', free: 0.2, used: 0, total: 0.2, borrowed: null, interest: null }],
    } as unknown as Balances;
    expect(fundsOf(unknownDebt, margin)).toEqual({
      quote: 0,
      base: 0.2,
      quoteCurrency: 'USDT',
      quoteBorrowed: 0,
      quoteInterest: 0,
      baseBorrowed: null,
      baseInterest: null,
    });
  });
});

describe('validate', () => {
  const msgs = (draft: OrderDraft, live: number | null = 100, r = spot) => validate(draft, r, live).map((e) => `${e.field}: ${e.message}`);

  it('asks for an amount and a limit price', () => {
    expect(msgs(d({}))).toEqual(['amount: Enter an amount']);
    expect(msgs(d({ type: 'limit', amount: 0.1 }))).toEqual(['price: Enter a limit price']);
  });

  it('checks the amount as it will be sent, floored onto the lot grid', () => {
    expect(msgs(d({ amount: 0.000005 }))).toEqual(['amount: Less than one lot (0.00001 BTC)']);
    // 0.000019 goes out as 0.00001: at the minimum amount, but worth 0.001 USDT.
    expect(msgs(d({ amount: 0.000019 }))).toEqual(['amount: Order value 0.001 USDT is below the 5 USDT minimum']);
    expect(msgs(d({ amount: 9001 }))).toEqual(['amount: Maximum amount is 9000 BTC']);
    expect(msgs(d({ amount: 0.1 }))).toEqual([]);
  });

  it('needs a live price only for a market order, and checks limit prices', () => {
    expect(msgs(d({ amount: 0.1 }), null)).toEqual(['form: No live price yet: a market order cannot be valued']);
    expect(msgs(d({ type: 'limit', amount: 0.1, price: 90 }), null)).toEqual([]);
    // Price limits apply to the price each side sends, so the typed one passes here.
    expect(msgs(d({ type: 'limit', amount: 0.1, price: 2_000_000 }))).toEqual([]);
  });

  it('counts contracts on a derivatives market and says when a market is not trading', () => {
    expect(msgs(d({ amount: 0.5 }), 100, swap)).toEqual(['amount: Less than one lot (1 contracts)']);
    expect(msgs(d({ amount: 3 }), 100, { ...swap, active: false })).toEqual(['form: The exchange does not trade this market now']);
  });
});

describe('funds', () => {
  it('blocks a spot order the balance cannot cover and warns when only the fee is short', () => {
    expect(sideCheck('buy', d({ amount: 0.1 }), spot, 100, funds(9, 1))).toEqual({ level: 'block', message: 'Not enough USDT: the buy needs 10, 9 available' });
    expect(sideCheck('buy', d({ amount: 0.1 }), spot, 100, funds(10, 1))).toEqual({ level: 'warn', message: 'With a 0.1% fee the buy needs 10.01 USDT, 10 available' });
    expect(sideCheck('sell', d({ amount: 0.1 }), spot, 100, funds(0, 0.05))).toEqual({ level: 'block', message: 'Not enough BTC: the sell needs 0.1, 0.05 available' });
    expect(sideCheck('sell', d({ amount: 0.05 }), spot, 100, funds(0, 0.05))).toBeNull();
  });

  it('leaves derivatives margin and unknown balances to the exchange', () => {
    expect(sideCheck('sell', d({ amount: 3 }), swap, 100, funds(0, null))).toBeNull();
    expect(sideCheck('buy', d({ amount: 0.1 }), spot, 100, funds(null, null))).toBeNull();
    expect(fundsCheck('buy', { amount: 1, price: 100 }, swap, 100, funds(0, null))).toBeNull();
  });

  it('checks each side as it will be sent: the rounded price and the minimum value there', () => {
    const tick5 = { ...spot, priceStep: 5, minCost: 100 };
    // A buy typed at 104 goes out at 100, which 100 USDT covers; only the fee is short.
    expect(sideCheck('buy', d({ type: 'limit', amount: 1, price: 104 }), tick5, null, funds(100, 0))).toEqual({ level: 'warn', message: 'With a 0.1% fee the buy needs 100.1 USDT, 100 available' });
    // At 99.9 with a tick of 1 a sell goes out at 100 and meets the minimum; a buy at 99 does not.
    const tick1 = { ...spot, priceStep: 1, minCost: 100 };
    const draft = d({ type: 'limit', amount: 1, price: 99.9 });
    expect(validate(draft, tick1, null)).toEqual([]);
    expect(sideCheck('sell', draft, tick1, null, funds(0, 1))).toBeNull();
    expect(sideCheck('buy', draft, tick1, null, funds(1000, 0))).toEqual({ level: 'block', message: 'Order value 99 USDT is below the 100 USDT minimum' });
  });

  it('estimates value, fee and the largest buy and sell', () => {
    expect(estimate(d({ amount: 0.1 }), spot, 100, funds(1000, 0.123456))).toEqual({ value: 10, fee: 0.01, maxBuy: 9.99, maxSell: 0.12345 });
    expect(estimate(d({ type: 'limit', amount: 0.1 }), spot, 100, funds(1000, 0))).toMatchObject({ value: null, maxBuy: 9.99, maxSell: 0 });
    expect(estimate(d({ type: 'limit', amount: 0.1 }), spot, null, funds(1000, 0))).toMatchObject({ maxBuy: null });
    expect(estimate(d({ amount: 10 }), swap, 100, funds(50, null))).toEqual({ value: 1, fee: 0.001, maxBuy: null, maxSell: null });
    // Valued as it will be sent: 19 on a lot of 10 goes out as 10.
    expect(estimate(d({ amount: 19 }), { ...swap, contractSize: 1 , amountStep: 10 }, 100, funds(5000, null))).toMatchObject({ value: 1000, fee: 1 });
  });
});

describe('prepare', () => {
  it('floors the amount and rounds a limit price the way that cannot worsen the fill', () => {
    const draft = d({ type: 'limit', amount: 0.123456, price: 100.019 });
    expect(prepare('buy', draft, spot, null)).toEqual({ amount: 0.12345, price: 100.01 });
    expect(prepare('sell', draft, spot, null)).toEqual({ amount: 0.12345, price: 100.02 });
    expect(prepare('buy', d({ amount: 0.1 }), spot, 100)).toEqual({ amount: 0.1 });
  });

  it('checks the minimums again after rounding and turns a grid error into a reason', () => {
    expect(prepare('buy', d({ type: 'limit', amount: 0.05, price: 100 }), spot, null)).toEqual({ amount: 0.05, price: 100 });
    expect(prepare('sell', d({ type: 'limit', amount: 0.05, price: 100.001 }), spot, null)).toEqual({ amount: 0.05, price: 100.01 });
    // 0.0499999 goes out as 0.04999: under the 5 USDT minimum at 100 only after rounding.
    expect(prepare('buy', d({ type: 'limit', amount: 0.0499999, price: 100 }), spot, null)).toEqual({ error: 'Order value 4.999 USDT is below the 5 USDT minimum' });
    expect(prepare('buy', d({ type: 'limit', amount: 0.04, price: 100 }), { ...spot, minCost: 5 }, null)).toEqual({ error: 'Order value 4 USDT is below the 5 USDT minimum' });
    expect(prepare('buy', d({ amount: 1 }), { ...spot, amountStep: 5e-13 }, 100)).toMatchObject({ error: expect.stringContaining('step size 5e-13') });
  });

  it('applies the price limits to the price each side sends', () => {
    const half = { ...spot, priceStep: 0.5, minPrice: 10, maxPrice: 10, minCost: null };
    // A sell typed at 9.8 goes out at 10; a buy typed at 10.2 goes out at 10.
    expect(validate(d({ type: 'limit', amount: 1, price: 9.8 }), half, null)).toEqual([]);
    expect(prepare('sell', d({ type: 'limit', amount: 1, price: 9.8 }), half, null)).toEqual({ amount: 1, price: 10 });
    expect(prepare('buy', d({ type: 'limit', amount: 1, price: 10.2 }), half, null)).toEqual({ amount: 1, price: 10 });
    expect(sideCheck('buy', d({ type: 'limit', amount: 1, price: 9.8 }), half, null, funds(1000, 1))).toEqual({ level: 'block', message: 'The buy price 9.5 USDT is below the 10 minimum' });
  });

  it('refuses a limit price that rounds to 0 or past a price limit', () => {
    const tick5 = { ...spot, priceStep: 5, minPrice: 1, minCost: 5 };
    expect(prepare('buy', d({ type: 'limit', amount: 10, price: 1 }), tick5, null)).toEqual({ error: '1 USDT rounds to 0 at the tick 5' });
    expect(prepare('buy', d({ type: 'limit', amount: 10, price: 7 }), { ...tick5, minPrice: 6 }, null)).toEqual({ error: 'The buy price 5 USDT is below the 6 minimum' });
    expect(prepare('sell', d({ type: 'limit', amount: 10, price: 7 }), { ...tick5, maxPrice: 8 }, null)).toEqual({ error: 'The sell price 10 USDT is above the 8 maximum' });
  });
});

describe('config', () => {
  it('reads the saved settings field by field over the defaults', () => {
    const steps = { tpSteps: FIRST_STEPS, slSteps: FIRST_STEPS };
    expect(readOrderFormConfig(undefined)).toEqual({ defaultType: 'market', confirm: false, postOnly: false, reduceOnly: false, timeInForce: 'GTC', keepOn: 'server', withoutSignInDays: 0, ...steps });
    expect(readOrderFormConfig({ defaultType: 'stop_loss', confirm: 'yes', postOnly: true, timeInForce: 'DAY', keepOn: 'broker' })).toEqual({
      defaultType: 'market', confirm: false, postOnly: true, reduceOnly: false, timeInForce: 'GTC', keepOn: 'server', withoutSignInDays: 0, ...steps,
    });
    const own = [{ after_us: 0, percent: 5 }, { after_us: 90_000_000, percent: 1 }];
    expect(readOrderFormConfig({ slSteps: own }).slSteps).toEqual(own);
    for (const bad of [[], [null], 'x', [{ after_us: 0, percent: 0 }], [own[0], own[0]], Array.from({ length: 11 }, (_, i) => ({ after_us: i * 1_000_000, percent: 1 }))]) {
      expect(readOrderFormConfig({ slSteps: bad }).slSteps).toEqual(FIRST_STEPS);
    }
    expect(readOrderFormConfig({ withoutSignInDays: 30 }).withoutSignInDays).toBe(30);
    for (const bad of [-1, 366, '30']) expect(readOrderFormConfig({ withoutSignInDays: bad }).withoutSignInDays).toBe(0);
    expect(readOrderFormConfig({ keepOn: 'exchange' }).keepOn).toBe('exchange');
    expect(readOrderFormConfig({ timeInForce: 'IOC' }).timeInForce).toBe('IOC');
    expect(readOrderFormConfig({ defaultType: 'limit' }).defaultType).toBe('limit');
  });

  it('turns the React settings into a config patch', () => {
    expect(legacyOrderFormConfig({ defaultOrderType: 'limit', defaultTimeInForce: 'FOK', confirmBeforeSubmit: true, postOnly: false, reduceOnly: true })).toEqual({
      defaultType: 'limit', confirm: true, postOnly: false, reduceOnly: true, timeInForce: 'FOK',
    });
    // DAY is not in the contract: the form opens on GTC.
    expect(legacyOrderFormConfig({ defaultTimeInForce: 'DAY' })).toEqual({});
    expect(legacyOrderFormConfig({ defaultOrderType: 'stop_loss' })).toEqual({ defaultType: 'market' });
    expect(legacyOrderFormConfig('x')).toEqual({});
  });
});

describe('margin rules, funds and borrow estimate (#495)', () => {
  const MARGIN: MarketInfo = { ...SPOT, market: 'margin', margin_modes: ['cross'], margin_loans: ['none', 'borrow', 'repay'] };
  const margin = rulesOf(MARGIN);

  it('reads margin_modes and margin_loans from market.info with empty defaults', () => {
    expect(margin.marginModes).toEqual(['cross']);
    expect(margin.marginLoans).toEqual(['none', 'borrow', 'repay']);
    expect(spot.marginModes).toEqual([]);
    expect(spot.marginLoans).toEqual([]);
    expect(rulesOf({ ...MARGIN, margin_loans: ['none', 'borrow'] }).marginLoans).toEqual(['none', 'borrow']);
  });

  it('enforces free balance with No loan and Repay debt, and allows exceeding free balance with Borrow', () => {
    expect(sideCheck('buy', d({ type: 'limit', amount: 15, price: 100 }), margin, null, funds(1000, 0.5), undefined, 'none')).toEqual({
      level: 'block',
      message: 'Not enough USDT: the buy needs 1500, 1000 available',
    });
    expect(sideCheck('sell', d({ type: 'limit', amount: 1, price: 100 }), margin, null, funds(1000, 0.5), undefined, 'none')).toEqual({
      level: 'block',
      message: 'Not enough BTC: the sell needs 1, 0.5 available',
    });
    expect(sideCheck('buy', d({ type: 'limit', amount: 15, price: 100 }), margin, null, funds(1000, 0.5), undefined, 'repay')).toEqual({
      level: 'block',
      message: 'Not enough USDT: the buy needs 1500, 1000 available',
    });
    expect(sideCheck('buy', d({ type: 'limit', amount: 15, price: 100 }), margin, null, funds(1000, 0.5), undefined, 'borrow')).toBeNull();
    expect(sideCheck('sell', d({ type: 'limit', amount: 1, price: 100 }), margin, null, funds(1000, 0.5), undefined, 'borrow')).toBeNull();
    expect(fundsCheck('buy', { amount: 15, price: 100 }, margin, null, funds(1000, 0.5), undefined, 'borrow')).toBeNull();
  });

  it('computes borrowed amounts as cost minus free balance for limit and market orders', () => {
    // Limit buy needs 1500 USDT (1000 free => borrows 500 USDT); sell needs 15 BTC (0.5 free => borrows 14.5 BTC).
    expect(borrowEstimate(d({ type: 'limit', amount: 15, price: 100 }), margin, null, funds(1000, 0.5))).toEqual({
      buy: { amount: 500, currency: 'USDT' },
      sell: { amount: 14.5, currency: 'BTC' },
      estimated: false,
    });
    // Covered on buy (200 <= 1000), borrows on sell (2 - 0.5 = 1.5 BTC).
    expect(borrowEstimate(d({ type: 'limit', amount: 2, price: 100 }), margin, null, funds(1000, 0.5))).toEqual({
      buy: null,
      sell: { amount: 1.5, currency: 'BTC' },
      estimated: false,
    });
    // Covered on both sides: nothing borrowed.
    expect(borrowEstimate(d({ type: 'limit', amount: 0.2, price: 100 }), margin, null, funds(1000, 0.5))).toEqual({
      buy: null,
      sell: null,
      estimated: false,
    });
    // Market order marks the amount as an estimate.
    expect(borrowEstimate(d({ type: 'market', amount: 15 }), margin, 100, funds(1000, 0.5))).toEqual({
      buy: { amount: 500, currency: 'USDT' },
      sell: { amount: 14.5, currency: 'BTC' },
      estimated: true,
    });
    // Unknown balances or missing limit price yield null without throwing.
    expect(borrowEstimate(d({ type: 'limit', amount: 15 }), margin, 100, funds(1000, 0.5))).toEqual({
      buy: null,
      sell: { amount: 14.5, currency: 'BTC' },
      estimated: false,
    });
    expect(borrowEstimate(d({ type: 'limit', amount: 15, price: 100 }), margin, null, funds(null, null))).toEqual({
      buy: null,
      sell: null,
      estimated: false,
    });
  });
});

describe('amountForShare (#536)', () => {
  it('sizes 50 % of 1000 USDT at a limit of 100 to an amount whose value plus the fee is not above 500, on the lot grid', () => {
    const res = amountForShare({ share: 50, of: 'quote', rules: spot, price: 100, funds: funds(1000, 0) });
    expect(res).toEqual({ amount: 4.995, capped: false });
    if ('amount' in res) {
      // Value plus the assumed taker fee stays within the 500 USDT the share covers.
      const value = valueOf(res.amount, 100, spot);
      expect(value).not.toBeNull();
      expect((value ?? 0) * (1 + ASSUMED_TAKER_FEE)).toBeLessThanOrEqual(500);
    }
    // 25 % and 75 % of the same balance, on the same grid.
    expect(amountForShare({ share: 25, of: 'quote', rules: spot, price: 100, funds: funds(1000, 0) })).toEqual({ amount: 2.4975, capped: false });
    expect(amountForShare({ share: 75, of: 'quote', rules: spot, price: 100, funds: funds(1000, 0) })).toEqual({ amount: 7.4925, capped: false });
  });

  it('gives 100 % the same amount as the Max buy and Holdings rows', () => {
    const f = funds(1000, 0.123456);
    const est = estimate(d({ amount: 0.1 }), spot, 100, f);
    expect(amountForShare({ share: 100, of: 'quote', rules: spot, price: 100, funds: f })).toEqual({ amount: est.maxBuy, capped: false });
    expect(amountForShare({ share: 100, of: 'base', rules: spot, price: 100, funds: f })).toEqual({ amount: est.maxSell, capped: false });
  });

  it('caps the sum over all accounts by what the selected account has free, and says so', () => {
    // 50 % of 5000 USDT over the accounts is 2500 USDT, but this account has 1000 free: capped at its max buy.
    expect(amountForShare({ share: 50, of: 'quote', rules: spot, price: 100, funds: funds(1000, 0), total: 5000 })).toEqual({ amount: 9.99, capped: true });
    // A sum not above the selected account is not capped: 50 % of 1500 is 750 USDT.
    expect(amountForShare({ share: 50, of: 'quote', rules: spot, price: 100, funds: funds(1000, 0), total: 1500 })).toEqual({ amount: 7.4925, capped: false });
    // The base side: 50 % of 4 BTC over the accounts, capped at the 0.5 BTC held here.
    expect(amountForShare({ share: 50, of: 'base', rules: spot, price: 100, funds: funds(0, 0.5), total: 4 })).toEqual({ amount: 0.5, capped: true });
    // Without a sum the share is taken of this account alone.
    expect(amountForShare({ share: 50, of: 'base', rules: spot, price: 100, funds: funds(0, 0.5) })).toEqual({ amount: 0.25, capped: false });
  });

  it('floors a capped amount back onto the lot grid when the maximum is off-grid', () => {
    // A valid max_amount need not be a multiple of the lot step: 1.05 on a 0.1 grid floors to 1.
    const off = { ...spot, amountStep: 0.1, maxAmount: 1.05 };
    expect(amountForShare({ share: 100, of: 'base', rules: off, price: 100, funds: funds(0, 2) })).toEqual({ amount: 1, capped: false });
    expect(amountForShare({ share: 100, of: 'quote', rules: off, price: 100, funds: funds(1000, 0) })).toEqual({ amount: 1, capped: false });
    // The all-accounts sum and the selected-account cap floor the same way.
    expect(amountForShare({ share: 100, of: 'base', rules: off, price: 100, funds: funds(0, 0.5), total: 4 })).toEqual({ amount: 0.5, capped: true });
  });

  it('refuses an unusable share, an unknown balance, no price, amounts under one lot or the minimum, and contracts', () => {
    const q = { share: 50, of: 'quote' as const, rules: spot, price: 100, funds: funds(1000, 0) };
    for (const share of [0, 101, 25.5]) {
      expect(amountForShare({ ...q, share })).toEqual({ error: 'Enter a whole percentage from 1 to 100' });
    }
    expect(amountForShare({ ...q, funds: funds(null, 0) })).toEqual({ error: 'The USDT balance is unknown' });
    expect(amountForShare({ ...q, of: 'base', funds: funds(0, null) })).toEqual({ error: 'The BTC balance is unknown' });
    expect(amountForShare({ ...q, price: null })).toEqual({ error: 'No price yet: the percentage cannot be valued' });
    // A market order without a live price has nothing to be valued at.
    expect(amountForShare({ ...q, price: 0 })).toEqual({ error: 'No price yet: the percentage cannot be valued' });
    // The exchange maximum still caps the amount: 100 % of 1 000 000 USDT would buy 9990 BTC, the maximum is 9000.
    expect(amountForShare({ ...q, share: 100, funds: funds(1_000_000, 0) })).toEqual({ amount: 9000, capped: false });
    // 10 % of 1 USDT at 100 is 0.00099 BTC: under a 0.001 minimum amount.
    expect(amountForShare({ ...q, share: 10, funds: funds(1, 0), rules: { ...spot, minAmount: 0.001 } })).toEqual({ error: '0.00099 BTC is below the 0.001 minimum' });
    // A sum of zero never fills an amount.
    expect(amountForShare({ ...q, total: 0 })).toEqual({ error: 'Less than one lot (0.00001 BTC)' });
    // Contracts have no maximums calculated yet: no percentage sizing there.
    expect(amountForShare({ share: 50, of: 'quote', rules: swap, price: 100, funds: funds(50, null) })).toEqual({ error: 'Percentage sizing is for spot markets' });
  });
});
