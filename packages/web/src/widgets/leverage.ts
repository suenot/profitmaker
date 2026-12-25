import { createEffect, createMemo, createSignal } from 'solid-js';
import { MAX_ORDER_LEVERAGE, leverageKey, leverageTerms, readLeverage, withLeverage, type LeverageTerms } from '../trading/leverage';
import type { TradeTarget } from '../trading/orders';
import type { WidgetEnv } from './env';

/**
 * The leverage of the next entry, for the widgets that send one (Place Order,
 * the DOM Ladder, the Scalper). It is remembered in this browser per account
 * and instrument, so every widget on the pair shows and sends the same one.
 */
export function createOrderLeverage(o: {
  env: Pick<WidgetEnv, 'bus' | 'prefs'>;
  target: () => TradeTarget | null;
  /** From market.info of the target; see createLeverageTerms. */
  terms: () => LeverageTerms;
}) {
  const key = createMemo(() => {
    const t = o.target();
    return t ? leverageKey(t) : '';
  });
  const saved = createMemo((): number | null => (key() ? (o.env.prefs.state.order_leverage[key()] ?? null) : null));
  // Typed text is for the pair it was typed for: another pair, or a value kept by another widget, replaces it.
  const [text, setText] = createSignal(() => {
    key();
    const s = saved();
    return s === null ? '' : String(s);
  });
  /** The order carries a leverage. Before market.info answers, one remembered for the pair says so. */
  const on = createMemo(() => {
    const terms = o.terms();
    return !!key() && (terms === undefined ? saved() !== null : terms !== null);
  });

  // The highest leverage the exchange gives the account, where it says so.
  const listKey = createMemo(() => {
    const t = o.target();
    const terms = o.terms();
    return t && terms ? JSON.stringify([t.account_id, t.exchange, terms]) : '';
  });
  const [limits, setLimits] = createSignal<{ key: string; max: ReadonlyMap<string, number | null> } | null>(null);
  createEffect(listKey, (k) => {
    if (!k) return;
    const [account_id, exchange, market_type] = JSON.parse(k) as [string, string, 'swap' | 'future'];
    let current = true;
    o.env.bus.query('account.leverageMarkets', { account_id, exchange, market_type }).then(
      (r) => current && setLimits({ key: k, max: new Map(r.markets.map((m) => [m.symbol, m.max_leverage])) }),
      // Without the list the exchange itself refuses a leverage above its limit.
      () => undefined,
    );
    return () => {
      current = false;
    };
  });
  const max = (): number | null => {
    const l = limits();
    const t = o.target();
    const m = l && t && l.key === listKey() ? l.max.get(t.symbol) : undefined;
    return m && m >= 1 ? Math.min(Math.floor(m), MAX_ORDER_LEVERAGE) : null;
  };

  const problem = (): string | null => {
    if (!on() || !text().trim()) return null;
    const top = max() ?? MAX_ORDER_LEVERAGE;
    const n = readLeverage(text());
    return n === null || n > top ? `Leverage is a whole number from 1 to ${top}` : null;
  };
  return {
    on,
    text,
    setText,
    max,
    /** Why the typed leverage cannot go out, or null. */
    problem,
    /** What an entry carries; undefined leaves the exchange its default. */
    value: (): number | undefined => (on() && !problem() ? (readLeverage(text()) ?? undefined) : undefined),
    /** Remembers the typed leverage for the account and the pair; an empty field forgets it. */
    commit() {
      if (!on() || problem()) return;
      const next = readLeverage(text());
      if (next !== saved()) o.env.prefs.set('order_leverage', withLeverage(o.env.prefs.state.order_leverage, key(), next));
      else setText(next === null ? '' : String(next));
    },
  };
}

export type OrderLeverage = ReturnType<typeof createOrderLeverage>;

/** Reads market.info for a widget that does not need the other trading rules. */
export function createLeverageTerms(bus: WidgetEnv['bus'], target: () => TradeTarget | null): () => LeverageTerms {
  const key = createMemo(() => {
    const t = target();
    return t && t.market !== 'spot' ? JSON.stringify([t.exchange, t.market, t.symbol]) : '';
  });
  const [known, setKnown] = createSignal<{ key: string; terms: 'swap' | 'future' | null } | null>(null);
  createEffect(key, (k) => {
    if (!k) return;
    const [exchange, market, symbol] = JSON.parse(k) as [string, TradeTarget['market'], string];
    let current = true;
    bus.query('market.info', { exchange, market, symbol }).then(
      (i) => current && setKnown({ key: k, terms: leverageTerms(i) }),
      () => undefined,
    );
    return () => {
      current = false;
    };
  });
  return () => {
    if (!key()) return null;
    const l = known();
    return l && l.key === key() ? l.terms : undefined;
  };
}
