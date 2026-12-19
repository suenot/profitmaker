import { US_PER_DAY, US_PER_HOUR, US_PER_MINUTE } from './clock';
import { DemoExchangeError } from './errors';
import type { PaperAccount } from './paper';

/** Days of invented history a new paper account starts with. */
export const HISTORY_DAYS = 14;

const BTC_PERP = 'BTC/USDT:USDT';
const ETH_PERP = 'ETH/USDT:USDT';

interface Step {
  day: number;
  hour: number;
  minute: number;
  run(account: PaperAccount, tUs: number): void;
}

function touch(account: PaperAccount, symbol: string, side: 'bid' | 'ask', tUs: number): number {
  const market = account.data.market(symbol, tUs);
  return account.data.bestPrices(market, tUs)[side];
}

const STEPS: readonly Step[] = [
  { day: 0, hour: 9, minute: 0, run: (a, t) => void a.deposit('spot', 'USDT', 20_000, t) },
  { day: 0, hour: 9, minute: 1, run: (a, t) => void a.deposit('spot', 'BTC', 0.25, t) },
  { day: 0, hour: 9, minute: 2, run: (a, t) => void a.deposit('spot', 'ETH', 3, t) },
  {
    day: 1,
    hour: 3,
    minute: 17,
    run: (a, t) => void a.createOrder({ symbol: 'SOL/USDT', type: 'market', side: 'buy', amount: 5_000 / touch(a, 'SOL/USDT', 'ask', t) }, t),
  },
  { day: 2, hour: 10, minute: 42, run: (a, t) => void a.createOrder({ symbol: 'BTC/USDT', type: 'market', side: 'sell', amount: 0.05 }, t) },
  { day: 3, hour: 1, minute: 5, run: (a, t) => void a.transfer({ code: 'USDT', amount: 5_000, from: 'spot', to: 'future' }, t) },
  { day: 4, hour: 6, minute: 0, run: (a, t) => void a.setLeverage(5, BTC_PERP, t) },
  {
    day: 4,
    hour: 6,
    minute: 3,
    run: (a, t) => void a.createOrder({ symbol: BTC_PERP, type: 'market', side: 'buy', amount: 10_000 / touch(a, BTC_PERP, 'ask', t) }, t),
  },
  { day: 6, hour: 14, minute: 0, run: (a, t) => void a.setLeverage(10, ETH_PERP, t) },
  {
    day: 6,
    hour: 14,
    minute: 9,
    run: (a, t) => {
      const value = Math.min(8_000, a.available('future', 'USDT', t) * 10 * 0.8);
      a.createOrder({ symbol: ETH_PERP, type: 'market', side: 'sell', amount: value / touch(a, ETH_PERP, 'bid', t) }, t);
    },
  },
  {
    day: 9,
    hour: 2,
    minute: 31,
    run: (a, t) => {
      const short = a.positions([ETH_PERP], t)[0];
      if (short !== undefined) {
        a.createOrder({ symbol: ETH_PERP, type: 'market', side: 'buy', amount: short.contracts / 2, reduceOnly: true }, t);
      }
    },
  },
  { day: 10, hour: 20, minute: 12, run: (a, t) => void a.createOrder({ symbol: 'ETH/USDT', type: 'market', side: 'buy', amount: 1 }, t) },
  {
    day: 12,
    hour: 4,
    minute: 48,
    run: (a, t) => {
      const amount = Math.min(10, Math.floor((a.balance('spot', t).SOL?.free ?? 0) / 2));
      if (amount > 0) a.createOrder({ symbol: 'SOL/USDT', type: 'market', side: 'sell', amount }, t);
    },
  },
  { day: 13, hour: 1, minute: 20, run: (a, t) => void a.transfer({ code: 'USDT', amount: 1_000, from: 'spot', to: 'funding' }, t) },
  {
    day: 13,
    hour: 18,
    minute: 6,
    run: (a, t) =>
      void a.createOrder({ symbol: 'BTC/USDT', type: 'limit', side: 'buy', amount: 0.02, price: 0.92 * touch(a, 'BTC/USDT', 'bid', t) }, t),
  },
];

/**
 * Plays two weeks of invented activity into a fresh account: deposits, spot trades,
 * transfers, two perpetual positions and one resting order. The history starts
 * HISTORY_DAYS before the UTC day of openedUs, so it is the same for every account
 * opened on that day. A step the venue refuses is skipped. Returns the steps that ran.
 */
export function seedHistory(account: PaperAccount, openedUs: number): number {
  const startUs = Math.floor(openedUs / US_PER_DAY) * US_PER_DAY - HISTORY_DAYS * US_PER_DAY;
  let ran = 0;
  for (const step of STEPS) {
    const tUs = startUs + step.day * US_PER_DAY + step.hour * US_PER_HOUR + step.minute * US_PER_MINUTE;
    if (tUs >= openedUs) break;
    try {
      step.run(account, tUs);
      ran += 1;
    } catch (error) {
      if (!(error instanceof DemoExchangeError)) throw error;
    }
  }
  return ran;
}
