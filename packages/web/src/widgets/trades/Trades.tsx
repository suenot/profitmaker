import { For, Show, createEffect, createMemo, createSignal, onSettled, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { ArrowDown, ArrowUp, Clock, DollarSign, Hash, TrendingDown, TrendingUp, type IconNode } from 'lucide';
import type { Trade } from '@profitmaker/types/contract';
import type { MarketHandle } from '../../data/client';
import type { TradeGap } from '../../data/tape';
import { formatClock } from '../../lib/time';
import { historyCursorKey } from '../../state/historyCursor';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { formatCompact, formatGrouped, formatSize, sourceDecimals } from '../format';
import { HistoryBar } from '../HistoryBar';
import { resolveLook, type WidgetLook } from '../look';
import { shownMarket, useMarketHandle } from '../market';
import { NoMarket, TapeGapLine, WidgetErrorLine } from '../parts';
import { playTradeBlip } from './blip';
import { isGap, withGaps } from './gaps';
import { keptScrollTop, standsAtEdge } from './reading';
import { mergedSource, newestEdge, processTrades, readTradesConfig, rowEmphasis, tapeColumns, tapeStats, tradeFilter } from './view';

/** Rows drawn above and below the visible ones. */
const OVERSCAN = 5;
/** A character of the 12 px monospace the rows are drawn with. */
const CHAR_PX = 7.25;

/**
 * The public trade tape: newest first by default,
 * filtered, sorted and merged as the settings say, large prints emphasized
 * (and a blip, when asked). Only the visible rows are in the DOM.
 */
export default function Trades(props: WidgetEnv) {
  const cfg = createMemo(() => readTradesConfig(props.widget().config));
  const look = createMemo(() => resolveLook(props.look(), cfg().look));
  const handle = useMarketHandle(props.data, props.instrument, 'trades');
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
  const shownGaps = createMemo((): readonly TradeGap[] => {
    const h = handle();
    if (!h) return [];
    const c = cursor();
    if (c === null) return h.tradeGaps();
    const histGaps = timeline()?.gaps ?? [];
    const all = [...h.tradeGaps(), ...histGaps].filter((g) => g.from_us <= c);
    return all.sort((a, b) => a.from_us - b.from_us);
  });
  const rows = createMemo(() => {
    const h = handle();
    if (!h) return [];
    const c = cfg();
    const cur = cursor();
    const source = cur === null ? h.trades() : (h.version(), h.history?.tradesAt(cur) ?? []);
    return processTrades(source, { filters: c.filters, sortBy: c.sortBy, sortOrder: c.sortOrder, mergeSamePrice: c.mergeSamePrice, limit: c.tradesLimit, gaps: shownGaps() });
  });
  /** What the tape draws: a gap has a place only among prints in time order. */
  const lines = createMemo((): readonly (Trade | TradeGap)[] => {
    const edge = newestEdge(cfg().sortBy, cfg().sortOrder);
    return edge ? withGaps(rows(), shownGaps(), (t) => t.ts_us, edge === 'top') : rows();
  });

  // A blip on a large print that just arrived. Every new print is checked
  // (by id, so prints sharing a time count); the prints the tape opened with
  // (its first data, history included, even when empty) and the ones that
  // came while the sound was off never sound, and a re-render (scrolling, a
  // settings change) stays silent. One blip per update, for the largest new
  // print the filters let through (a merged one counts).
  let seen: { handle: MarketHandle; ids: Set<string> } | null = null;
  createEffect(
    () => {
      const h = handle();
      return { h, version: h?.version() ?? 0, raw: h?.trades() ?? [], filters: cfg().filters, on: cfg().soundOnLarge, value: cfg().largeTradeValue };
    },
    ({ h, version, raw, filters, on, value }) => {
      if (!h || version === 0) return;
      const before = seen?.handle === h ? seen.ids : null;
      seen = { handle: h, ids: new Set(raw.map((t) => t.id)) };
      if (!before || !on || !value) return;
      const shown = tradeFilter(filters);
      let loudest: Trade | undefined;
      for (const t of raw) {
        if (before.has(t.id) || !shown(t) || t.price * t.amount < value) continue;
        if (!loudest || t.price * t.amount > loudest.price * loudest.amount) loudest = t;
      }
      if (!loudest) return;
      try {
        playTradeBlip(loudest.side === 'buy' ? 'buy' : 'sell');
      } catch {
        // Autoplay policy or no audio device: a missing blip is not worth an error.
      }
    },
  );

  // Trade prices carry the instrument's tick: print every shown price exactly (2 to 8 decimals).
  const priceDecimals = createMemo(() => sourceDecimals(rows().map((t) => t.price)));
  const time = (t: Trade) =>
    formatClock(t.ts_us, { tz: props.prefs.state.tz, precision: handle()?.tradePrecision(mergedSource.get(t) ?? t) ?? 'ms', unit: props.prefs.state.time_unit });
  const stats = createMemo(() => tapeStats(rows()));

  const drawnMarket = () => shownMarket(props, handle()?.error());
  return (
    <div
      class="flex h-full w-full flex-col outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
      tabindex={0}
      data-pm-trades=""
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
      <Show when={drawnMarket()} fallback={<NoMarket instrument={props.instrument()} signIn="Sign in to view trades" />}>
        <div class="min-h-0 flex-1 overflow-hidden">
          <Tape
            market={handle()?.key}
            trades={rows()}
            lines={lines()}
            live={!inHistory() && (handle()?.status() === 'live' || handle()?.status() === 'polling')}
            showHeader={cfg().showTableHeader}
            largeValue={cfg().highlightLarge ? cfg().largeTradeValue : 0}
            look={look()}
            ownRowHeight={cfg().look?.rowHeight !== undefined}
            follow={!inHistory() && cfg().autoScroll ? newestEdge(cfg().sortBy, cfg().sortOrder) : null}
            time={time}
            price={(p) => formatGrouped(p, priceDecimals(), priceDecimals())}
          />
        </div>
        <Show when={cfg().showStats && rows().length > 0}>
          <div class="mt-2 grid shrink-0 grid-cols-4 gap-2 border-t border-gray-200 pt-2 text-xs dark:border-white/10" data-pm-trades-stats="">
            <Stat icon={Hash} label="Volume:" value={formatGrouped(stats().totalAmount, 0, 8)} />
            <Stat icon={DollarSign} label="Total:" value={formatCompact(stats().totalVolume)} />
            <Stat icon={TrendingUp} label="Buys:" value={String(stats().buyCount)} tone="up" />
            <Stat icon={TrendingDown} label="Sells:" value={String(stats().sellCount)} tone="down" />
          </div>
        </Show>
        <HistoryBar timeline={timeline()} cursor={cursor()} tz={props.prefs.state.tz} unit={props.prefs.state.time_unit} onSelect={setCursor} onStep={stepHistory} />
      </Show>
    </div>
  );
}

function Stat(props: { icon: IconNode; label: string; value: string; tone?: 'up' | 'down' }) {
  return (
    <div class="rounded border border-terminal-border bg-terminal-widget p-2">
      <div class={['flex items-center gap-1', props.tone === 'up' ? 'pm-up-text' : props.tone === 'down' ? 'pm-down-text' : 'pm-tape-muted']}>
        <Icon icon={props.icon} size={12} />
        <span>{props.label}</span>
      </div>
      <div class="pm-tape-strong font-mono">{props.value}</div>
    </div>
  );
}

/** The virtualized rows: fixed height, only the visible ones (and a few around) in the DOM. */
function Tape(props: {
  /** The market the prints are of. */
  market: string | undefined;
  trades: readonly Trade[];
  /** The prints with the gaps between them: one line of the tape each. */
  lines: readonly (Trade | TradeGap)[];
  live: boolean;
  showHeader: boolean;
  /** Quote value at or above which a row is emphasized; 0 turns it off. */
  largeValue: number;
  look: WidgetLook;
  /** The widget picked its own row height (the classic tape keeps 20 px otherwise). */
  ownRowHeight: boolean;
  /** Edge kept in view as prints arrive, until the reader scrolls away from it; null leaves the scroll alone. */
  follow: 'top' | 'bottom' | null;
  time: (t: Trade) => string;
  price: (p: number) => string;
}) {
  return (
    <Show
      when={props.trades.length > 0}
      fallback={
        <div class="pm-tape-muted flex h-full flex-1 items-center justify-center">
          <div class="text-center">
            <div class="mb-2 text-lg font-medium">No trades available</div>
            <div class="text-sm">{props.live ? 'Waiting for trade data...' : 'No active subscription'}</div>
          </div>
        </div>
      }
    >
      <TapeRows {...props} />
    </Show>
  );
}

/** The header and the scrolled rows; mounted once there are prints, so it can measure its scroller. */
function TapeRows(props: Parameters<typeof Tape>[0]) {
  const rowH = () => (props.look.tape === 'classic' && !props.ownRowHeight ? 20 : props.look.rowHeight);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewH, setViewH] = createSignal(0);
  const [viewW, setViewW] = createSignal(0);
  let scroller: HTMLDivElement | undefined;
  onSettled(() => {
    if (!scroller) return;
    const measure = () => {
      if (!scroller) return;
      setViewH(scroller.clientHeight);
      setViewW(scroller.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    return () => ro.disconnect();
  });
  const start = createMemo(() => Math.max(0, Math.floor(scrollTop() / rowH()) - OVERSCAN));
  const end = createMemo(() => Math.min(props.lines.length, Math.ceil((scrollTop() + viewH()) / rowH()) + OVERSCAN));
  const visible = createMemo(() => {
    const prints: { trade: Trade; line: number }[] = [];
    const gaps: { gap: TradeGap; line: number }[] = [];
    for (let line = start(); line < end(); line++) {
      const l = props.lines[line]!;
      if (isGap(l)) gaps.push({ gap: l, line });
      else prints.push({ trade: l, line });
    }
    return { prints, gaps };
  });

  // Auto-scroll: the tape follows its newest prints while the reader stands at
  // that edge. Away from it the lines in view stay where they are, also when
  // the limit drops old ones, until the reader comes back to the edge.
  const [reading, setReading] = createSignal(false);
  const scrollTo = (top: number) => {
    if (!scroller) return;
    scroller.scrollTop = top;
    // The scroll event comes a frame later: the rows of the new place are drawn before that.
    setScrollTop(scroller.scrollTop);
  };
  const toNewest = (edge: 'top' | 'bottom' | null = props.follow) => {
    setReading(false);
    scrollTo(edge === 'top' ? 0 : (scroller?.scrollHeight ?? 0));
  };
  const onScroll = (el: HTMLDivElement) => {
    setScrollTop(el.scrollTop);
    if (props.follow) setReading(!standsAtEdge(props.follow, el));
  };
  createEffect(
    () => ({ market: props.market, follow: props.follow, lines: props.lines, rowH: rowH(), viewH: viewH(), ...untrack(() => ({ reading: reading(), top: scrollTop() })) }),
    (now, before) => {
      if (!scroller || !now.follow) return;
      // From the place before the change: a browser has moved the scroller already when the list got shorter.
      const kept = now.reading && before && now.market === before.market && now.follow === before.follow ? keptScrollTop(before, now, now.top) : null;
      if (kept === null) return toNewest(now.follow);
      if (kept !== scroller.scrollTop) scrollTo(kept);
      // A taller widget or a shorter list can put the reader at the edge without a scroll event.
      if (standsAtEdge(now.follow, scroller)) setReading(false);
    },
  );

  // The widest time and price of the rows in view decide the shares; every time has the same length.
  const columns = createMemo(() => {
    const shown = visible().prints;
    const longest = (of: (t: Trade) => string) => shown.reduce((max, { trade }) => Math.max(max, of(trade).length), 0);
    return tapeColumns(longest(props.time), Math.max(8, longest((t) => props.price(t.price))), viewW(), CHAR_PX);
  }, { equals: (a, b) => a.template === b.template });

  const position = (line: number): JSX.CSSProperties => ({
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    height: `${rowH()}px`,
    transform: `translateY(${line * rowH()}px)`,
  });

  return (
    <div class="flex h-full w-full flex-col">
      <Show when={props.showHeader}>
        <div
          class="pm-tape-head grid shrink-0 select-none gap-x-2 border-b border-gray-200/50 px-2 py-1 text-xs font-medium dark:border-white/10"
          style={{ 'grid-template-columns': columns().template }}
        >
          <div class="flex items-center gap-1">
            <Icon icon={Clock} size={12} />
            <span>Time</span>
          </div>
          <div class="text-right">Price</div>
          <div class="text-right">Size</div>
          <Show when={columns().total}>
            <div class="text-right">Total</div>
          </Show>
        </div>
      </Show>
      <div class="relative min-h-0 flex-1">
        <div ref={(el) => (scroller = el)} class="h-full overflow-auto" onScroll={(e) => onScroll(e.currentTarget)}>
          <div style={{ height: `${props.lines.length * rowH()}px`, width: '100%', position: 'relative' }}>
            <For each={visible().gaps} keyed={false}>
              {(g) => (
                <div style={position(g().line)}>
                  <TapeGapLine gap={g().gap} />
                </div>
              )}
            </For>
            <For each={visible().prints} keyed={false}>
              {(print) => {
                const trade = () => print().trade;
                const isBuy = () => trade().side === 'buy';
                const value = () => trade().price * trade().amount;
                const em = () => rowEmphasis(value(), props.largeValue);
                const side = () => (isBuy() ? 'bid' : 'ask');
                return (
                  <Show
                    when={props.look.tape !== 'classic'}
                    fallback={
                      <div style={position(print().line)}>
                        <div
                          class={['pm-tape-row grid gap-x-2 px-2 font-mono text-xs', { 'font-semibold': em().large }]}
                          style={{
                            height: `${rowH()}px`,
                            'line-height': `${rowH()}px`,
                            'grid-template-columns': columns().template,
                            'background-color': `hsl(var(${isBuy() ? '--pm-tape-up' : '--pm-tape-down'}) / ${em().alpha})`,
                            'box-shadow': em().large ? `inset 2px 0 0 var(${isBuy() ? '--pm-tape-up-edge' : '--pm-tape-down-edge'})` : undefined,
                          }}
                        >
                          <div class="pm-tape-time flex items-center">{props.time(trade())}</div>
                          <div class={['flex items-center justify-end text-right', isBuy() ? 'pm-up-text' : 'pm-down-text']}>{props.price(trade().price)}</div>
                          <div class="pm-tape-strong flex items-center justify-end text-right">{formatSize(trade().amount)}</div>
                          <Show when={columns().total}>
                            <div class={['flex items-center justify-end text-right', isBuy() ? 'pm-up-text' : 'pm-down-text']}>{formatGrouped(value(), 2, 2)}</div>
                          </Show>
                        </div>
                      </div>
                    }
                  >
                    <div
                      style={{
                        ...position(print().line),
                        'font-size': 'var(--pm-row-font)',
                        'grid-template-columns': columns().template,
                        background: props.look.tape === 'tinted' ? `var(--pm-book-${side()}-zone)` : undefined,
                        'box-shadow': em().large ? `inset 2px 0 0 var(--pm-book-${side()}-text)` : undefined,
                      }}
                      class={[
                        'grid items-center gap-x-2 px-2 font-mono leading-none hover:bg-terminal-accent/60',
                        { 'border-b border-terminal-border': props.look.tape === 'tinted', 'font-semibold': em().large },
                      ]}
                    >
                      <div class="text-terminal-muted">{props.time(trade())}</div>
                      <div class="text-right" style={{ color: `var(--pm-book-${side()}-text)` }}>
                        {props.price(trade().price)}
                      </div>
                      <div class="text-right text-terminal-text">{formatSize(trade().amount)}</div>
                      <Show when={columns().total}>
                        <div class="text-right" style={{ color: `var(--pm-book-${side()}-text)` }}>
                          {formatGrouped(value(), 2, 2)}
                        </div>
                      </Show>
                    </div>
                  </Show>
                );
              }}
            </For>
          </div>
        </div>
        <Show when={reading() && props.follow}>
          {(edge) => (
            <button
              type="button"
              class={[
                'absolute left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-terminal-border bg-terminal-widget px-2 py-0.5 text-xs text-terminal-text shadow-md outline-none hover:bg-terminal-accent focus-visible:ring-2 focus-visible:ring-brand/50',
                edge() === 'top' ? 'top-1' : 'bottom-1',
              ]}
              onClick={() => toNewest()}
            >
              <Icon icon={edge() === 'top' ? ArrowUp : ArrowDown} size={12} />
              Newest
            </button>
          )}
        </Show>
      </div>
    </div>
  );
}
