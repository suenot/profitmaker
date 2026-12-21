import type { MyTrade } from '@profitmaker/types/contract';
import { fillKey, type Deal, type DealFill } from '../../state/deals';

/** The quote currency of a symbol: USDT of BTC/USDT and of BTC/USDT:USDT. */
export const quoteOf = (symbol: string) => symbol.split('/')[1]?.split(':')[0] ?? '';

/** Figures of a deal in one quote currency. */
export interface QuoteFigures {
  quote: string;
  /** Value sold (credited). */
  credited: number;
  /** Value bought (debited). */
  debited: number;
  /** Fees paid in this currency. */
  fees: number;
  /** Gains of the amounts closed, at the average entry price of each symbol. */
  realized: number;
  /** realized - fees. For a closed deal it equals credited - debited - fees. */
  pnl: number;
}

export interface DealStats {
  fills: number;
  buys: number;
  sells: number;
  pairs: string[];
  byQuote: QuoteFigures[];
  /** Fees paid in currencies that are not a quote of the deal (BNB, a base coin). */
  otherFees: { currency: string; cost: number }[];
  openUs: number | null;
  lastUs: number | null;
  /** Every symbol's bought and sold amounts match: the deal is closed. */
  closed: boolean;
  /** Amount still held per symbol (bought - sold), for an open deal. */
  open: { symbol: string; amount: number }[];
}

/** Amounts below this share of the traded size are taken as zero (float noise). */
const FLAT = 1e-9;

/** Realized gains per symbol at the average entry price: a long sold or a short bought back above or below it. */
function realizedBySymbol(fills: readonly DealFill[]): Map<string, number> {
  const out = new Map<string, number>();
  const pos = new Map<string, { amount: number; avg: number }>();
  for (const f of [...fills].sort((a, b) => a.ts_us - b.ts_us)) {
    const p = pos.get(f.symbol) ?? { amount: 0, avg: 0 };
    const signed = f.side === 'buy' ? f.amount : -f.amount;
    if (p.amount === 0 || Math.sign(p.amount) === Math.sign(signed)) {
      const size = Math.abs(p.amount) + f.amount;
      p.avg = (p.avg * Math.abs(p.amount) + f.price * f.amount) / size;
      p.amount += signed;
    } else {
      const closing = Math.min(f.amount, Math.abs(p.amount));
      out.set(f.symbol, (out.get(f.symbol) ?? 0) + closing * (f.price - p.avg) * Math.sign(p.amount));
      p.amount += signed;
      // Past zero the rest opens the other way at this price.
      if (Math.abs(signed) > closing) p.avg = f.price;
      if (Math.abs(p.amount) <= FLAT * Math.max(1, f.amount)) p.amount = 0;
    }
    pos.set(f.symbol, p);
  }
  return out;
}

export function dealStats(deal: Pick<Deal, 'fills'>): DealStats {
  const quotes = new Map<string, QuoteFigures>();
  const other = new Map<string, number>();
  const net = new Map<string, { amount: number; size: number }>();
  let buys = 0;
  let openUs: number | null = null;
  let lastUs: number | null = null;
  for (const f of deal.fills) {
    const quote = quoteOf(f.symbol);
    const q = quotes.get(quote) ?? { quote, credited: 0, debited: 0, fees: 0, realized: 0, pnl: 0 };
    const value = f.price * f.amount;
    if (f.side === 'buy') {
      q.debited += value;
      buys += 1;
    } else q.credited += value;
    if (f.fee && f.fee.cost) {
      if (f.fee.currency === quote) q.fees += f.fee.cost;
      else other.set(f.fee.currency, (other.get(f.fee.currency) ?? 0) + f.fee.cost);
    }
    quotes.set(quote, q);
    const n = net.get(f.symbol) ?? { amount: 0, size: 0 };
    n.amount += f.side === 'buy' ? f.amount : -f.amount;
    n.size = Math.max(n.size, f.amount);
    net.set(f.symbol, n);
    if (f.ts_us > 0) {
      openUs = openUs === null ? f.ts_us : Math.min(openUs, f.ts_us);
      lastUs = lastUs === null ? f.ts_us : Math.max(lastUs, f.ts_us);
    }
  }
  for (const [symbol, gain] of realizedBySymbol(deal.fills)) {
    const q = quotes.get(quoteOf(symbol));
    if (q) q.realized += gain;
  }
  const byQuote = [...quotes.values()].map((q) => ({ ...q, pnl: q.realized - q.fees }));
  const open = [...net.entries()].filter(([, n]) => Math.abs(n.amount) > FLAT * Math.max(1, n.size)).map(([symbol, n]) => ({ symbol, amount: n.amount }));
  return {
    fills: deal.fills.length,
    buys,
    sells: deal.fills.length - buys,
    pairs: [...net.keys()].sort(),
    byQuote,
    otherFees: [...other.entries()].map(([currency, cost]) => ({ currency, cost })),
    openUs,
    lastUs,
    closed: deal.fills.length > 0 && open.length === 0,
    open,
  };
}

/** A fill read through account.myTrades as a deal fill. */
export function fillOf(t: MyTrade, accountId: string): DealFill {
  const f = {
    account_id: accountId,
    exchange: t.exchange,
    market: t.market,
    symbol: t.symbol,
    id: t.id,
    order_id: t.order_id,
    side: t.side,
    price: t.price,
    amount: t.amount,
    fee: t.fee ? { currency: t.fee.currency, cost: t.fee.cost } : null,
    ts_us: t.ts_us,
  };
  return { key: fillKey(f), ...f };
}

const laneOf = (f: DealFill) => JSON.stringify([f.account_id, f.market, f.symbol]);

/**
 * New fills as deals, one per round trip of a symbol in an account: a deal
 * starts when the position leaves zero and closes when it is back at zero. A
 * symbol whose open deal (one symbol, still holding) is in `deals` goes on in
 * that deal. Fills already in a deal are skipped, so an import can run again.
 */
export function importRoundTrips(
  deals: readonly Deal[],
  fills: readonly DealFill[],
  make: (first: DealFill) => Deal,
): { created: Deal[]; extended: Deal[] } {
  const known = new Set(deals.flatMap((d) => d.fills.map((f) => f.key)));
  const fresh = [...new Map(fills.filter((f) => !known.has(f.key)).map((f) => [f.key, f])).values()].sort((a, b) => a.ts_us - b.ts_us);
  // Open single-symbol deals go on: their lane starts at the amount they hold.
  const extended = new Map<string, Deal>();
  const position = new Map<string, number>();
  const current = new Map<string, Deal>();
  for (const d of deals) {
    const lanes = new Set(d.fills.map(laneOf));
    if (lanes.size !== 1) continue;
    const s = dealStats(d);
    if (s.closed || s.open.length !== 1) continue;
    const lane = [...lanes][0]!;
    const last = current.get(lane);
    if (last && (dealStats(last).lastUs ?? 0) >= (s.lastUs ?? 0)) continue;
    current.set(lane, d);
    position.set(lane, s.open[0]!.amount);
  }
  const created: Deal[] = [];
  for (const f of fresh) {
    const lane = laneOf(f);
    let deal = current.get(lane);
    if (!deal) {
      deal = make(f);
      created.push(deal);
      current.set(lane, deal);
      position.set(lane, 0);
    } else if (!created.includes(deal) && !extended.has(deal.id)) {
      // A copy, so the caller saves it as a whole.
      deal = { ...deal, fills: [...deal.fills] };
      extended.set(deal.id, deal);
      current.set(lane, deal);
    }
    deal.fills.push(f);
    const pos = (position.get(lane) ?? 0) + (f.side === 'buy' ? f.amount : -f.amount);
    if (Math.abs(pos) <= FLAT * Math.max(1, f.amount)) {
      current.delete(lane);
      position.delete(lane);
    } else position.set(lane, pos);
  }
  return { created, extended: [...extended.values()] };
}

/** Deals closed with a gain, of the closed ones (%), and the gains and losses in one quote. */
export function summary(deals: readonly Deal[], quote: string): { closed: number; wins: number; winRate: number; profit: number; loss: number } {
  let closed = 0;
  let wins = 0;
  let profit = 0;
  let loss = 0;
  for (const d of deals) {
    const s = dealStats(d);
    if (!s.closed || s.byQuote.length !== 1 || s.byQuote[0]!.quote !== quote) continue;
    closed += 1;
    const pnl = s.byQuote[0]!.pnl;
    if (pnl > 0) {
      wins += 1;
      profit += pnl;
    } else loss += pnl;
  }
  return { closed, wins, winRate: closed > 0 ? (wins / closed) * 100 : 0, profit, loss };
}

/** The quote most closed deals are in: the currency the summary uses. */
export function mainQuote(deals: readonly Deal[]): string {
  const count = new Map<string, number>();
  for (const d of deals) for (const q of dealStats(d).byQuote) count.set(q.quote, (count.get(q.quote) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'USDT';
}

/** 2d 4h 15m between two times (µs). */
export function formatSpan(fromUs: number, toUs: number): string {
  const minutes = Math.max(0, Math.floor((toUs - fromUs) / 60_000_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return [d ? `${d}d` : '', h ? `${h}h` : '', m || (!d && !h) ? `${m}m` : ''].filter(Boolean).join(' ');
}
