import { For, Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { WidgetEnv } from '../env';
import { adaptivePriceDecimals, formatCompact } from '../format';
import { resolveLook, type WidgetLook } from '../look';
import { useMarketHandle } from '../market';
import { NoInstrument, WidgetErrorLine } from '../parts';
import { TICK_SAMPLE_LEVELS, bookTickSize, buildRows, formatStep, readOrderBookConfig, stepDecimals, GROUP_MULTIPLIERS, type BookRow } from './book';
import { DepthChart } from './DepthChart';

/**
 * The order book (React: OrderBookWidgetV2): asks above the spread, bids
 * below, best prices meeting in the middle. Price grouping by the
 * instrument's tick, the cumulative or notional column, and a depth chart
 * view. Settings live in the widget config.
 */
export default function OrderBook(props: WidgetEnv) {
  const cfg = createMemo(() => readOrderBookConfig(props.widget().config));
  const look = createMemo(() => resolveLook(props.look(), cfg().look));
  const handle = useMarketHandle(props.data, props.instrument, 'orderbook');
  const book = () => handle()?.book() ?? null;

  // The tick, kept per instrument: it only shrinks as finer gaps show up, so
  // the grouping steps do not jump.
  let tickState: { key: string; tick: number } | null = null;
  const tick = createMemo((): number | undefined => {
    const i = props.instrument();
    const b = book();
    if (!i) return undefined;
    const key = [i.exchange, i.market, i.symbol].join('|');
    const prev = tickState?.key === key ? tickState.tick : undefined;
    if (!b) return prev;
    const prices = [...b.bids.slice(0, TICK_SAMPLE_LEVELS), ...b.asks.slice(0, TICK_SAMPLE_LEVELS)].map((l) => l[0]);
    if (prices.length === 0) return prev;
    const next = bookTickSize(prices, prev);
    tickState = { key, tick: next };
    return next;
  });
  const step = () => {
    const t = tick();
    return t !== undefined && cfg().groupMultiplier > 1 ? t * cfg().groupMultiplier : undefined;
  };
  const rows = createMemo(() => {
    const b = book();
    return b ? buildRows(b.bids, b.asks, { depth: cfg().displayDepth, step: step() }) : null;
  });
  const priceDecimals = createMemo(() => {
    const s = step();
    if (s) return stepDecimals(s);
    const r = rows();
    if (!r) return cfg().priceDecimals;
    return adaptivePriceDecimals([...r.asks.map((x) => x.price), ...r.bids.map((x) => x.price)], cfg().priceDecimals);
  });
  // The depth chart draws the raw book: its decimals follow the raw prices, not the grouping step.
  const depthDecimals = createMemo(() => {
    const b = book();
    if (!b || cfg().view !== 'depth') return cfg().priceDecimals;
    return adaptivePriceDecimals([...b.bids.slice(0, TICK_SAMPLE_LEVELS), ...b.asks.slice(0, TICK_SAMPLE_LEVELS)].map((l) => l[0]), cfg().priceDecimals);
  });
  const classic = () => look().book === 'classic';
  const price = (p: number) => p.toFixed(priceDecimals());

  return (
    <div class="flex h-full w-full flex-col" data-pm-orderbook="">
      <Show when={handle()?.error()}>{(err) => <WidgetErrorLine message={err().message} />}</Show>
      <Show when={props.instrument()} fallback={<NoInstrument />}>
        <Show
          when={rows()}
          fallback={
            <div class="flex flex-1 items-center justify-center text-terminal-muted">
              <div class="text-center">{handle()?.status() === 'connecting' ? 'Loading orderbook data...' : 'Waiting for data...'}</div>
            </div>
          }
        >
          {(r) => (
            <Show
              when={cfg().view !== 'depth'}
              fallback={<DepthChart bids={book()?.bids ?? []} asks={book()?.asks ?? []} priceDecimals={depthDecimals()} amountDecimals={cfg().amountDecimals} />}
            >
              <div class={['flex flex-1 flex-col', { 'space-y-1': classic() }]}>
                <div
                  class={['grid grid-cols-3 gap-2 border-b border-terminal-border px-2 font-medium text-terminal-muted', classic() ? 'py-1 text-xs' : 'items-center']}
                  style={classic() ? undefined : { 'font-size': 'var(--pm-row-font)', height: `${look().rowHeight}px` }}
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
                  <div class="text-right">Volume</div>
                  <div class="text-right">{cfg().showCumulative ? 'Cumul.' : 'Total'}</div>
                </div>
                <BookSide side="ask" rows={r().asks} look={look()} cumulative={cfg().showCumulative} max={r()} price={price} amountDecimals={cfg().amountDecimals} />
                <Show
                  when={classic()}
                  fallback={
                    <div
                      class="flex shrink-0 items-center justify-center gap-2 border-y border-terminal-border bg-terminal-accent font-mono"
                      style={{ height: `${look().rowHeight}px`, 'font-size': 'var(--pm-row-font)' }}
                    >
                      <span class="text-terminal-text">{price(r().spread)}</span>
                      <span class="text-terminal-muted">{r().spreadPct.toFixed(4)}%</span>
                    </div>
                  }
                >
                  <div class="shrink-0 border-y border-terminal-border bg-terminal-accent p-2 text-center">
                    <div class="text-xs text-terminal-text">Spread: {price(r().spread)}</div>
                    <div class="text-xs text-terminal-muted">({r().spreadPct.toFixed(4)}%)</div>
                  </div>
                </Show>
                <BookSide side="bid" rows={r().bids} look={look()} cumulative={cfg().showCumulative} max={r()} price={price} amountDecimals={cfg().amountDecimals} />
              </div>
            </Show>
          )}
        </Show>
      </Show>
    </div>
  );
}

/**
 * One side of the book. Asks are drawn best price at the bottom. Rows are
 * positional: a new book updates the rows in place instead of rebuilding them.
 */
function BookSide(props: {
  side: 'ask' | 'bid';
  rows: readonly BookRow[];
  look: WidgetLook;
  cumulative: boolean;
  max: { maxAmount: number; maxCumulative: number };
  price: (p: number) => string;
  amountDecimals: number;
}) {
  const isAsk = () => props.side === 'ask';
  const n = () => props.rows.length;
  // Asks top to bottom are worst to best.
  const ordered = createMemo(() => (isAsk() ? [...props.rows].reverse() : props.rows));
  const rowH = () => props.look.rowHeight;
  const third = (r: BookRow) => (props.cumulative ? r.cumulative.toFixed(props.amountDecimals) : formatCompact(r.total));
  const share = (r: BookRow) => {
    const ladder = props.look.book === 'ladder';
    const level = ladder || !props.cumulative ? r.amount : r.cumulative;
    const max = ladder || !props.cumulative ? props.max.maxAmount : props.max.maxCumulative;
    return max > 0 ? Math.min(100, (level / max) * 100) : 0;
  };
  const position = (i: number): JSX.CSSProperties => ({
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    height: `${rowH()}px`,
    transform: `translateY(${i * rowH()}px)`,
  });

  return (
    <div class="flex flex-1 flex-col overflow-auto" data-pm-book-side={props.side}>
      <div
        style={{
          height: `${n() * rowH()}px`,
          width: '100%',
          position: 'relative',
          'flex-shrink': '0',
          // Asks sit against the spread, so the best prices meet in the middle.
          'margin-top': isAsk() && props.look.book !== 'classic' ? 'auto' : undefined,
        }}
      >
        <For each={ordered()} keyed={false}>
          {(row, i) => (
            <Show
              when={props.look.book !== 'classic'}
              fallback={
                <div style={position(i)} class={['pm-book-row grid grid-cols-3 gap-2 border-l-2 px-2 py-1 text-xs', isAsk() ? 'is-ask' : 'is-bid']}>
                  <div class="pm-book-price font-mono leading-none">{props.price(row().price)}</div>
                  <div class="text-right font-mono leading-none text-terminal-text">{row().amount.toFixed(props.amountDecimals)}</div>
                  <div class="text-right font-mono leading-none text-terminal-muted">{third(row())}</div>
                </div>
              }
            >
              <div
                style={{
                  ...position(i),
                  'font-size': 'var(--pm-row-font)',
                  background: props.look.book === 'ladder' ? `var(--pm-book-${props.side}-zone)` : undefined,
                }}
                class={['grid grid-cols-3 items-center gap-2 px-2 leading-none hover:bg-terminal-accent/60', { 'border-b border-terminal-border': props.look.book === 'ladder' }]}
              >
                <span
                  aria-hidden="true"
                  class="pointer-events-none absolute inset-y-0 right-0"
                  style={{
                    width: `${share(row())}%`,
                    background: props.look.book === 'ladder' ? 'var(--pm-book-volume-bar)' : `var(--pm-book-${props.side}-bar)`,
                  }}
                />
                <div class="relative font-mono" style={{ color: `var(--pm-book-${props.side}-text)` }}>
                  {props.price(row().price)}
                </div>
                <div class="relative text-right font-mono text-terminal-text">{row().amount.toFixed(props.amountDecimals)}</div>
                <div class="relative text-right font-mono text-terminal-muted">{third(row())}</div>
              </div>
            </Show>
          )}
        </For>
      </div>
    </div>
  );
}
