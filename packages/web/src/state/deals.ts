import type { Deal } from '@profitmaker/types';
import type { DocHost } from '../persist/host';
import { isRow } from './sanitize';

/**
 * Deals the user keeps in this browser (the deals widget, Phase 4). The shape
 * is the React client's for now; the widget port moves its times to µs with
 * a version 2 of this document.
 */
export interface DealsDoc {
  deals: Deal[];
}

export const DEALS_VERSION = 1;

export function loadDeals(data: unknown, version: number): DealsDoc | undefined {
  if (version !== DEALS_VERSION || !isRow(data) || !Array.isArray(data.deals)) return undefined;
  return { deals: data.deals.filter((d): d is Deal => isRow(d) && typeof d.id === 'string' && Array.isArray(d.trades)) };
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
    remove(id: string) {
      doc.update((d) => {
        const i = d.deals.findIndex((x) => x.id === id);
        if (i !== -1) d.deals.splice(i, 1);
      });
    },
  };
}
