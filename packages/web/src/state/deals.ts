import type { Market } from '@profitmaker/types/contract';
import type { DocHost } from '../persist/host';
import { isRow } from './sanitize';

/**
 * Deals the user keeps in this browser (the Deals widget). Version 2 keeps the
 * fills themselves, with µs times and the account and wallet they came from;
 * every figure (value bought and sold, fees, P&L, duration) is computed from
 * them when shown (`widgets/deals/model.ts`), never stored. Version 1 was the
 * React client's shape: local-time strings and stored totals.
 */

/** One own fill in a deal. */
export interface DealFill {
  /** Unique across accounts: JSON [account_id, market, symbol, id]. */
  key: string;
  /** Null for a fill moved from the React client, which did not keep it. */
  account_id: string | null;
  exchange: string;
  market: Market;
  symbol: string;
  id: string;
  order_id: string | null;
  side: 'buy' | 'sell';
  price: number;
  amount: number;
  fee: { currency: string; cost: number } | null;
  ts_us: number;
}

export interface Deal {
  id: string;
  name: string;
  note: string;
  created_ts_us: number;
  fills: DealFill[];
}

export interface DealsDoc {
  deals: Deal[];
}

export const DEALS_VERSION = 2;

export const fillKey = (f: Pick<DealFill, 'account_id' | 'market' | 'symbol' | 'id'>) => JSON.stringify([f.account_id, f.market, f.symbol, f.id]);

/** What a version 1 deal is trusted to have; the rest is checked when it is read. */
interface DealV1 {
  id: string;
  name?: unknown;
  note?: unknown;
  trades: unknown[];
  /** Stored totals and dates, not read: version 2 counts them from the fills. */
  [field: string]: unknown;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const quoteOf = (symbol: string) => symbol.split('/')[1]?.split(':')[0] ?? '';

function isFill(v: unknown): v is DealFill {
  return (
    isRow(v) &&
    typeof v.key === 'string' &&
    typeof v.symbol === 'string' &&
    (v.side === 'buy' || v.side === 'sell') &&
    num(v.price) !== null &&
    num(v.amount) !== null &&
    num(v.ts_us) !== null
  );
}

/** A React deal (version 1) as a version 2 one: its trades become fills, local-time strings become µs. */
export function dealFromV1(d: DealV1, now: number = Date.now() * 1000): Deal {
  const fills = d.trades.flatMap((t): DealFill[] => {
    if (!isRow(t) || typeof t.symbol !== 'string') return [];
    const side = t.side;
    if (side !== 'buy' && side !== 'sell') return [];
    const price = num(t.price);
    const amount = num(t.amount);
    if (price === null || amount === null) return [];
    // The React client wrote "YYYY-MM-DD HH:mm:ss" in the browser's zone.
    const ms = typeof t.datetime === 'string' ? Date.parse(t.datetime.replace(' ', 'T')) : Number.NaN;
    const id = typeof t.uuid === 'string' && t.uuid ? t.uuid : `${t.symbol}-${t.datetime}-${t.side}`;
    const fee = num(t.fee);
    const f: Omit<DealFill, 'key'> = {
      account_id: null,
      exchange: '',
      market: t.symbol.includes(':') ? 'futures' : 'spot',
      symbol: t.symbol,
      id,
      order_id: typeof t.order === 'string' && t.order ? t.order : null,
      side,
      price,
      amount,
      fee: fee ? { currency: quoteOf(t.symbol), cost: fee } : null,
      ts_us: Number.isFinite(ms) ? ms * 1000 : 0,
    };
    return [{ key: fillKey(f), ...f }];
  });
  const firstUs = fills.reduce((m, f) => (f.ts_us > 0 && f.ts_us < m ? f.ts_us : m), Number.POSITIVE_INFINITY);
  return {
    id: d.id,
    name: typeof d.name === 'string' && d.name ? d.name : 'Deal',
    note: typeof d.note === 'string' ? d.note : '',
    created_ts_us: Number.isFinite(firstUs) ? firstUs : now,
    fills,
  };
}

/** React deals (the `deals-store` list) that have an id and trades, in version 2. */
export function dealsFromV1(list: unknown[]): Deal[] {
  return list.filter((d): d is Record<string, unknown> & DealV1 => isRow(d) && typeof d.id === 'string' && Array.isArray(d.trades)).map((d) => dealFromV1(d));
}

export function loadDeals(data: unknown, version: number): DealsDoc | undefined {
  if (!isRow(data) || !Array.isArray(data.deals)) return undefined;
  if (version === 1) return { deals: dealsFromV1(data.deals) };
  if (version !== DEALS_VERSION) return undefined;
  return {
    deals: data.deals
      .filter((d): d is Deal => isRow(d) && typeof d.id === 'string' && Array.isArray(d.fills))
      .map((d) => ({ ...d, name: typeof d.name === 'string' ? d.name : 'Deal', note: typeof d.note === 'string' ? d.note : '', fills: d.fills.filter(isFill) })),
  };
}

export type Deals = ReturnType<typeof createDeals>;

export function createDeals(host: DocHost) {
  const doc = host.define<DealsDoc>({ name: 'deals', version: DEALS_VERSION, initial: () => ({ deals: [] }), load: loadDeals });
  return {
    doc,
    state: doc.state,
    upsert(deal: Deal) {
      doc.update((d) => {
        const i = d.deals.findIndex((x) => x.id === deal.id);
        if (i === -1) d.deals.push(deal);
        else d.deals[i] = deal;
      });
    },
    /** Adds several deals at once (one save). */
    addMany(deals: readonly Deal[]) {
      if (deals.length === 0) return;
      doc.update((d) => {
        d.deals.push(...deals);
      });
    },
    remove(id: string) {
      doc.update((d) => {
        const i = d.deals.findIndex((x) => x.id === id);
        if (i !== -1) d.deals.splice(i, 1);
      });
    },
  };
}
