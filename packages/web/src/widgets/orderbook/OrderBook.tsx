import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { MarketInfo } from '@profitmaker/types/contract';
import { historyCursorKey } from '../../state/historyCursor';
import type { WidgetEnv } from '../env';
import { adaptivePriceDecimals, decimalsOf, formatCompact, formatGrouped } from '../format';
import { HistoryBar } from '../HistoryBar';
import { resolveLook, type WidgetLook } from '../look';
import { shownMarket, useMarketHandle } from '../market';
import { NoMarket, WidgetErrorLine } from '../parts';
import { TICK_SAMPLE_LEVELS, bidShare, buildRows, decimalsTick, formatStep, levelsThatFit, readOrderBookConfig, stepDecimals, topOf, GROUP_MULTIPLIERS, type BookRow } from './book';
import { DepthChart } from './DepthChart';

const usableStep = (s: number | null | undefined): number | undefined => (typeof s === 'number' && Number.isFinite(s) && s > 0 ? s : undefined);

/**
 * The order book: asks above, bids below, the best prices meeting at a middle
 * line with the mid price and the spread. The levels fill the window, so the
 * best prices are always in view; bars show the depth; the bar under the book
 * compares the bid and ask size shown. The tick and lot come from the
 * instrument's trading rules (`market.info`), the price grouping is in steps
 * of that tick, and a click on a level fills the price in the group's Place
 * Order.
 */
export default function OrderBook(props: WidgetEnv) {
  const cfg = createMemo(() => readOrderBookConfig(props.widget().config));
  const look = createMemo(() => resolveLook(props.look(), cfg().look));
  const handle = useMarketHandle(props.data, props.instrument, 'orderbook');
  const [localCursor, setLocalCursor] = createSignal<number | null>(null);
  const cursorKey = createMemo(() => {
    const g = props.group();
    const i = props.instrument();
    return g && i ? historyCursorKey(g.id, i) : null;
  });
  const cursor = () => {
    const k = cursorKey();
    return k && props.historyCursor ? props.historyCursor.get(k) : localCursor();
  };
  const setCursor = (ts_us: number | null) => {
    const k = cursorKey();
    if (k && props.historyCursor) props.historyCursor.set(k, ts_us);
    else setLocalCursor(ts_us);
  };
  const inHistory = () => cursor() !== null;
  const timeline = createMemo(() => {
    const h = handle();
    if (!h?.history) return null;
    h.version();
    return h.history.timeline();
  });
  const book = createMemo(() => {
    const h = handle();
    if (!h) return null;
    const c = cursor();
    if (c === null) return h.book();
    h.version();
    return h.history?.bookAt(c) ?? null;
  });
  const stepHistory = (dir: -1 | 1) => {
    const h = handle();
    const hist = h?.history;
    const tl = timeline();
    if (!hist || !tl) return;
    const c = cursor();
    if (dir === -1) {
      const prev = hist.prevTimestamp(c ?? tl.end_us);
      if (prev !== null) setCursor(prev);
    } else if (c !== null) {
      setCursor(hist.nextTimestamp(c));
    }
  };

  // The trading rules of the instrument: its exact tick and lot.
  const instKey = createMemo(() => {
    const i = props.instrument();
    return i ? JSON.stringify([i.exchange, i.market, i.symbol]) : null;
  });
  const [info, setInfo] = createSignal<{ key: string; info: MarketInfo | null } | null>(null);
  createEffect(
    () => instKey(),
    (k) => {
      if (!k) return;
      const [exchange, market, symbol] = JSON.parse(k) as [string, MarketInfo['market'], string];
      let live = true;
      // A bus that cannot answer leaves the rules unknown: the book still shows.
      Promise.resolve()
        .then(() => props.bus.query('market.info', { exchange, market, symbol }))
        .then(
        (r) => live && setInfo({ key: k, info: r }),
        () => live && setInfo({ key: k, info: null }),
      );
      return () => {
        live = false;
      };
    },
  );
  const rules = () => {
    const i = info();
    return i && i.key === instKey() ? i.info : null;
  };

  // Without a price step from the exchange: the finest decimals the book has shown for this instrument.
  let seen: { key: string; tick: number } | null = null;
  const tick = createMemo((): number | undefined => {
    const exact = usableStep(rules()?.price_step);
    if (exact) return exact;
    const k = instKey();
    const b = book();
    if (!k) return undefined;
    const prev = seen?.key === k ? seen.tick : undefined;
    if (!b) return prev;
    const next = decimalsTick([...b.bids.slice(0, TICK_SAMPLE_LEVELS), ...b.asks.slice(0, TICK_SAMPLE_LEVELS)].map((l) => l[0]), prev);
    if (next !== undefined) seen = { key: k, tick: next };
    return next;
  });
  const step = () => {
    const t = tick();
    return t !== undefined && cfg().groupMultiplier > 1 ? t * cfg().groupMultiplier : undefined;
  };

  // The levels per side fill the body; before it is measured, the configured depth.
  const [bodyHeight, setBodyHeight] = createSignal(0);
  // One observer, on the body drawn now: the Book/Depth switch removes and redraws it.
  let observer: ResizeObserver | undefined;
  const measure = (el: HTMLDivElement) => {
    observer?.disconnect();
    observer = undefined;
    if (typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(([e]) => setBodyHeight(e?.contentRect.height ?? 0));
    observer.observe(el);
  };
  onCleanup(() => observer?.disconnect());
  const levels = () => (bodyHeight() > 0 ? levelsThatFit(bodyHeight(), look().rowHeight) : cfg().displayDepth);

  const rows = createMemo(() => {
    const b = book();
    return b ? buildRows(b.bids, b.asks, { depth: levels(), step: step() }) : null;
  });
  const top = createMemo(() => {
    const b = book();
    return b ? topOf(b.bids, b.asks) : null;
  });
  const exactTick = () => usableStep(rules()?.price_step) !== undefined;
  /** Decimals of the raw tick: the exchange's exactly, an inferred one no fewer than the configured minimum. */
  const tickDecimals = () => {
    const t = tick();
    if (!t) return cfg().priceDecimals;
    return exactTick() ? stepDecimals(t) : Math.max(stepDecimals(t), cfg().priceDecimals);
  };
  const priceDecimals = createMemo(() => {
    const s = step();
    if (s) return stepDecimals(s);
    if (tick()) return tickDecimals();
    const r = rows();
    if (!r) return cfg().priceDecimals;
    return adaptivePriceDecimals([...r.asks.map((x) => x.price), ...r.bids.map((x) => x.price)], cfg().priceDecimals);
  });
  const amountDecimals = () => {
    const lot = usableStep(rules()?.amount_step);
    return lot ? stepDecimals(lot) : cfg().amountDecimals;
  };
  // The depth chart draws the raw book: its decimals follow the tick, not the grouping step.
  const depthDecimals = () => tickDecimals();
  const price = (p: number) => formatGrouped(p, priceDecimals());
  const amount = (a: number) => formatGrouped(a, amountDecimals());

  const pickGroup = () => {
    const g = props.group();
    return g && g.color !== 'transparent' ? g.id : null;
  };
  const pick = (p: number, side: 'bid' | 'ask') => {
    if (inHistory()) return;
    const g = pickGroup();
    const k = instKey();
    if (g && k) props.picks.pick(g, { price: p, side, instrument: k });
  };

  const rowH = () => look().rowHeight;
  const classic = () => look().book === 'classic';

  const drawnMarket = () => shownMarket(props, handle()?.error());
  return (
    <div
      class="flex h-full w-full flex-col outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
      tabindex={0}
      data-pm-orderbook=""
      onKeyDown={(e) => {
        if (e.target instanceof HTMLElement && (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepHistory(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepHistory(1);
        }
      }}
    >
      <Show when={drawnMarket() && handle()?.error()}>{(err) => <WidgetErrorLine message={err().message} />}</Show>
      <Show when={drawnMarket()} fallback={<NoMarket instrument={props.instrument()} signIn="Sign in to view the order book" />}>
        <Show
          when={rows()}
          fallback={
            <div class="flex flex-1 items-center justify-center text-terminal-muted">
              <div class="text-center">
                {inHistory() ? 'No data recorded at this moment (gap in stream)' : handle()?.status() === 'connecting' ? 'Loading orderbook data...' : 'Waiting for data...'}
              </div>
            </div>
          }
        >
          {(r) => (
            <Show
              when={cfg().view !== 'depth'}
              fallback={<DepthChart bids={book()?.bids ?? []} asks={book()?.asks ?? []} priceDecimals={depthDecimals()} amountDecimals={amountDecimals()} />}
            >
              <div
                class="grid shrink-0 grid-cols-3 items-center gap-2 border-b border-terminal-border px-2 font-medium text-terminal-muted"
                style={{ 'font-size': 'var(--pm-row-font)', height: `${rowH()}px` }}
              >
                <div class="flex min-w-0 items-center gap-1">
                  <span>Price</span>
                  <Show when={tick()}>
                    {(t) => (
                      <select
                        aria-label="Price grouping"
                        title="Price grouping"
                        value={String(cfg().groupMultiplier)}
                        onChange={(e) => props.setConfig({ groupMultiplier: Number(e.currentTarget.value) })}
                        class="min-w-0 cursor-pointer rounded border border-terminal-border bg-transparent px-0.5 font-mono text-terminal-muted outline-none hover:text-terminal-text"
                        style={{ 'font-size': 'inherit' }}
                      >
                        <For each={GROUP_MULTIPLIERS}>
                          {(m) => (
                            <option value={String(m)} class="bg-terminal-widget text-terminal-text" selected={m === cfg().groupMultiplier}>
                              {formatStep(t() * m)}
                            </option>
                          )}
                        </For>
                      </select>
                    )}
                  </Show>
                </div>
                <div class="text-right">Size</div>
                <div class="text-right">{cfg().showCumulative ? 'Sum' : 'Total'}</div>
              </div>
              <div ref={measure} class="flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
                <BookSide side="ask" rows={r().asks} levels={levels()} look={look()} cumulative={cfg().showCumulative} max={r()} price={price} amount={amount} onPick={pickGroup() && !inHistory() ? pick : undefined} />
                <div
                  class={['flex shrink-0 items-center justify-center gap-2 border-y border-terminal-border font-mono', classic() ? 'bg-terminal-accent/60' : 'bg-terminal-accent']}
                  style={{ height: `${rowH()}px`, 'font-size': 'var(--pm-row-font)' }}
                  data-pm-book-mid=""
                >
                  <Show when={top()} fallback={<span class="text-terminal-muted">One side of the book is empty</span>}>
                    {(t) => (
                      <>
                        <span class="font-semibold text-terminal-text" title="Mid price">
                          {formatGrouped(t().mid, tickDecimals(), Math.min(12, Math.max(tickDecimals(), decimalsOf(t().mid, tickDecimals() + 1))))}
                        </span>
                        <span class="text-terminal-muted" title="Spread between the best ask and the best bid">
                          spread {formatGrouped(t().spread, tickDecimals())} · {t().spreadBps.toFixed(t().spreadBps < 10 ? 2 : 1)} bps
                        </span>
                      </>
                    )}
                  </Show>
                </div>
                <BookSide side="bid" rows={r().bids} levels={levels()} look={look()} cumulative={cfg().showCumulative} max={r()} price={price} amount={amount} onPick={pickGroup() && !inHistory() ? pick : undefined} />
              </div>
              <Imbalance share={bidShare(r())} />
            </Show>
          )}
        </Show>
        <HistoryBar timeline={timeline()} cursor={cursor()} tz={props.prefs.state.tz} unit={props.prefs.state.time_unit} onSelect={setCursor} onStep={stepHistory} />
      </Show>
    </div>
  );
}

/** The bid and ask size of the shown levels, as one split bar. */
function Imbalance(props: { share: number }) {
  const pct = () => Math.round(props.share * 100);
  return (
    <div class="flex h-5 shrink-0 items-center gap-2 border-t border-terminal-border px-2 font-mono text-[11px]" data-pm-book-imbalance="" title="Size of the bids and asks shown">
      <span style={{ color: 'var(--pm-book-bid-text)' }}>B {pct()}%</span>
      <div class="flex h-1 flex-1 overflow-hidden rounded-full">
        <div style={{ width: `${pct()}%`, background: 'var(--pm-book-bid-text)', opacity: '0.7' }} />
        <div class="flex-1" style={{ background: 'var(--pm-book-ask-text)', opacity: '0.7' }} />
      </div>
      <span style={{ color: 'var(--pm-book-ask-text)' }}>{100 - pct()}% S</span>
    </div>
  );
}

/**
 * One side of the book, exactly `levels` rows high. Asks are drawn with the
 * best price at the bottom, against the middle line; a thin book leaves the
 * space away from the middle empty. Rows are positional: a new book updates
 * them in place.
 */
function BookSide(props: {
  side: 'ask' | 'bid';
  rows: readonly BookRow[];
  levels: number;
  look: WidgetLook;
  cumulative: boolean;
  max: { maxAmount: number; maxCumulative: number };
  price: (p: number) => string;
  amount: (a: number) => string;
  onPick: ((price: number, side: 'bid' | 'ask') => void) | undefined;
}) {
  const isAsk = () => props.side === 'ask';
  const ordered = createMemo(() => (isAsk() ? [...props.rows].reverse() : props.rows));
  const rowH = () => props.look.rowHeight;
  const third = (r: BookRow) => (props.cumulative ? props.amount(r.cumulative) : formatCompact(r.total));
  // Bars: the depth to here when the third column is the running sum, the level's own size otherwise (and in the ladder).
  const share = (r: BookRow) => {
    const own = props.look.book === 'ladder' || !props.cumulative;
    const level = own ? r.amount : r.cumulative;
    const max = own ? props.max.maxAmount : props.max.maxCumulative;
    return max > 0 ? Math.min(100, (level / max) * 100) : 0;
  };

  return (
    <div
      class={['flex shrink-0 flex-col overflow-hidden', { 'justify-end': isAsk() }]}
      style={{ height: `${props.levels * rowH()}px` }}
      data-pm-book-side={props.side}
    >
      <For each={ordered()} keyed={false}>
        {(row) => (
          <div
            role={props.onPick ? 'button' : undefined}
            tabindex={props.onPick ? 0 : undefined}
            title={props.onPick ? 'Use this price in Place Order' : undefined}
            onClick={() => props.onPick?.(row().price, props.side)}
            onKeyDown={(e) => {
              if (!props.onPick || (e.key !== 'Enter' && e.key !== ' ')) return;
              e.preventDefault();
              props.onPick(row().price, props.side);
            }}
            style={{
              height: `${rowH()}px`,
              'font-size': 'var(--pm-row-font)',
              background: props.look.book === 'ladder' ? `var(--pm-book-${props.side}-zone)` : undefined,
            }}
            class={[
              'relative grid shrink-0 grid-cols-3 items-center gap-2 px-2 leading-none',
              props.look.book === 'classic' ? ['pm-book-row border-l-2', isAsk() ? 'is-ask' : 'is-bid'] : 'hover:bg-terminal-accent/60',
              { 'border-b border-terminal-border': props.look.book === 'ladder', 'cursor-pointer': !!props.onPick },
            ]}
            data-pm-book-row={props.side}
          >
            <span
              aria-hidden="true"
              class="pointer-events-none absolute inset-y-0 right-0"
              style={{
                width: `${share(row())}%`,
                background: props.look.book === 'ladder' ? 'var(--pm-book-volume-bar)' : `var(--pm-book-${props.side}-bar)`,
              }}
            />
            <div class="pm-book-price relative font-mono" style={{ color: `var(--pm-book-${props.side}-text)` }}>
              {props.price(row().price)}
            </div>
            <div class="relative text-right font-mono text-terminal-text">{props.amount(row().amount)}</div>
            <div class="relative text-right font-mono text-terminal-muted">{third(row())}</div>
          </div>
        )}
      </For>
    </div>
  );
}
