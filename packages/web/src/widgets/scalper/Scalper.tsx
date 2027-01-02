import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Crosshair, LocateFixed, Lock, MoveVertical } from 'lucide';
import type { Position } from '@profitmaker/types/contract';
import { createHotkeyHandler } from '../../lib/hotkeyHandler';
import { hotkeyHint, withHotkey } from '../../lib/hotkeys';
import { formatClock } from '../../lib/time';
import { conditionalLabel, conditionalsOf, priceText } from '../../trading/conditionals';
import { TRADE_BLOCK_NOTICE, tradeTarget, type TradeTarget } from '../../trading/orders';
import { Icon } from '../../ui/Icon';
import { SandboxMark } from '../../ui/SandboxMark';
import { useAccountHandle } from '../account';
import { themeVersion } from '../chart/palette';
import { createTradeActions } from '../dom/actions';
import { createPriceGrid } from '../dom/grid';
import { LeverageInput } from '../dom/LeverageInput';
import { PrintWindow, buildLadder, priceAt, type LadderRow } from '../dom/ladder';
import type { WidgetEnv } from '../env';
import { formatVolume } from '../footprint/aggregate';
import { decimalsOf, formatGrouped, formatSize, sizeDecimals } from '../format';
import { createLeverageTerms, createOrderLeverage } from '../leverage';
import { shownMarket, useMarketHandle } from '../market';
import { GROUP_MULTIPLIERS, formatStep, stepDecimals } from '../orderbook/book';
import { NoMarket, TapeGapLine, WidgetErrorLine } from '../parts';
import { isGap, withGaps } from '../trades/gaps';
import { CLUSTER_SECONDS, clusterLabel, MAX_ROW_HEIGHT, MIN_ROW_HEIGHT, PANES, TICKS_PER_CANDLE, readScalperConfig, reorderPanes, resizePanes, visiblePanes, type PaneId, type PaneLayout } from './config';
import { bookZoneAt, drawBook, ownCellText, drawBubbles, drawClusters, drawTicks, readScalperColors, type BookFrame, type BookZone, type ClusterFrame, type ScalperColors, type TickFrame } from './draw';
import { formatShort, clusterCandles, printRow, rowAt, tapeRows, tickCandles, type AxisView } from './model';
import { SKEW_US, contractSizeOf, dayStartUs, isInverse, netSize, openPnl, openingSize, quoteOf, sessionPnl, unrealizedOf, type SessionPnl } from './pnl';

/** Prints kept for the clusters, ticks and tape: an hour (60 one-minute clusters), at most this many. */
const PRINT_WINDOW_US = 3_600_000_000;
const PRINT_CAP = 20_000;
const MAX_CLUSTER_CANDLES = 60;
const MAX_TICK_CANDLES = 120;
const TAPE_ROWS = 200;

type Pointer = 'move' | 'click' | 'leave';

/**
 * Scalper: views of one instrument on one shared price
 * axis, so a price sits at the same height in every pane: clusters, tick
 * candles, bubbles, the book and the tape. The axis is the DOM Ladder's grid
 * (`dom/grid.ts`): rows on multiples of the tick, the wheel pans, Shift+wheel
 * sets the row height, Ctrl+wheel the step. A click on the book's bid side
 * places a limit buy on that row, on the ask side a limit sell; a click on
 * your own size in the outer columns cancels those orders. Keys 1 to 5 toggle
 * the panes, the trading hotkeys work while it has focus.
 *
 * Orders go only to the group's own account and instrument (#208); without
 * them it shows the market and a trade click says what is missing.
 */
export default function Scalper(props: WidgetEnv) {
  const cfg = createMemo(() => readScalperConfig(props.widget().config));
  const bookH = useMarketHandle(props.data, props.instrument, 'orderbook');
  const tapeH = useMarketHandle(props.data, props.instrument, 'trades');
  const book = () => bookH()?.book() ?? null;
  const instKey = () => {
    const i = props.instrument();
    return i ? [i.exchange, i.market, i.symbol].join('|') : '';
  };

  // ---- account ---------------------------------------------------------------

  const trade = createMemo(() => tradeTarget(props.group()));
  const target = (): TradeTarget | null => {
    const t = trade();
    return 'target' in t ? t.target : null;
  };
  const blocked = () => {
    const t = trade();
    return 'block' in t ? t.block : null;
  };
  const sandbox = () => props.bus.accounts().some((a) => a.id === target()?.account_id && a.sandbox === true);
  // "Today" moves at midnight of the terminal's time zone.
  const [clock, setClock] = createSignal(Date.now());
  const timer = setInterval(() => setClock(Date.now()), 60_000);
  onCleanup(() => clearInterval(timer));
  const today = createMemo(() => dayStartUs(clock(), props.prefs.state.tz));

  const scope = (type: 'orders' | 'positions' | 'myTrades') => {
    const t = target();
    if (!t || (type === 'positions' && t.market === 'spot')) return null;
    return { account_id: t.account_id, exchange: t.exchange, market: t.market, type, symbol: t.symbol, ...(type === 'myTrades' ? { since_us: today() } : {}) };
  };
  const ordersH = useAccountHandle(props.data, () => scope('orders'));
  const positionsH = useAccountHandle(props.data, () => scope('positions'));
  const fillsH = useAccountHandle(props.data, () => scope('myTrades'));
  const myOrders = createMemo(() => {
    const t = target();
    return t ? (ordersH()?.orders()?.orders ?? []).filter((o) => o.symbol === t.symbol && o.status === 'open') : [];
  });
  // Conditional orders the server keeps for this account and instrument.
  const conds = createMemo(() => conditionalsOf(props.bus.conditionals(), target()));
  const positions = createMemo((): Position[] => {
    const t = target();
    return t ? (positionsH()?.positions()?.positions ?? []).filter((p) => p.symbol === t.symbol && p.contracts > 0) : [];
  });
  const position = () => positions()[0] ?? null;
  /** The exchange's open P&L of the position (all of it, also what is older than today); null when it does not say. */
  const unrealized = () => {
    let sum: number | null = null;
    for (const p of positions()) {
      const u = unrealizedOf(p);
      if (u !== null) sum = (sum ?? 0) + u;
    }
    return sum;
  };

  // ---- axis and data -----------------------------------------------------------

  const grid = createPriceGrid({
    instKey,
    book,
    saved: () => cfg(),
    save: (patch) => props.setConfig(patch),
    rowHeights: { min: MIN_ROW_HEIGHT, max: MAX_ROW_HEIGHT },
  });
  const { tick, autoStep, ownMultiplier, step, decimals, rowHeight, follow, toggleFollow, snap } = grid;
  const view = createMemo((): AxisView | null => {
    const c = grid.center();
    const s = step();
    return c === null || !s ? null : { center: c, step: s, rowHeight: rowHeight() };
  });
  const price = (p: number) => p.toFixed(decimals());

  // Its own prints, per instrument: the shared tape holds the last 1000.
  let prints: { key: string; window: PrintWindow } | null = null;
  const tape = createMemo(() => {
    const key = instKey();
    const t = tapeH()?.trades() ?? [];
    if (prints?.key !== key) prints = { key, window: new PrintWindow(PRINT_WINDOW_US, PRINT_CAP) };
    const list = prints.window.ingest(t, tapeH()?.tradeGaps());
    return { list, first: prints.window.firstIndex, gaps: prints.window.gaps };
  });
  const lastPrint = () => {
    const l = tape().list;
    return l.length ? l[l.length - 1]! : null;
  };
  // Prints keep the decimals they came with: the tick is read off the book
  // and can be coarser than the prices that trade.
  const printDecimals = createMemo(() => {
    const l = tape().list;
    let d = stepDecimals(tick() ?? 1);
    for (let i = Math.max(0, l.length - 200); i < l.length; i++) d = Math.max(d, decimalsOf(l[i]!.price, 8));
    return d;
  });

  // The size before today does not change during the day. It is settled
  // once, from one position read and a fills read that started after it
  // (`openingSize`); until then the P&L waits.
  let first: { key: string; net: number; span: { sent: number; read: number } } | null = null;
  let start: { key: string; size: number } | null = null;
  const pnl = createMemo((): (SessionPnl & { openNow: number | null; total: number | null }) | { unavailable: string } | null => {
    const t = target();
    const fills = fillsH()?.myTrades()?.trades;
    if (!t || !fills) return null;
    if (isInverse(t.symbol)) return { unavailable: `not counted for inverse contracts (settled in ${quoteOf(t.symbol)})` };
    const since = today();
    const mine = fills.filter((f) => f.symbol === t.symbol);
    const unit = t.market === 'spot' ? 1 : (contractSizeOf(mine) ?? position()?.contract_size ?? (mine.length ? null : 1));
    if (unit === null) return { unavailable: 'the contract size is not known' };
    const key = [t.account_id, t.symbol, since].join('|');
    if (start?.key !== key) {
      if (t.market === 'spot') start = { key, size: 0 };
      else {
        const ps = positionsH()?.readSpan();
        const fs = fillsH()?.readSpan();
        if (!positionsH()?.positions() || !ps || !fs) return null;
        if (first?.key !== key) first = { key, net: netSize(positions(), t.symbol), span: ps };
        const size = openingSize(first.net, first.span, mine, fs, since);
        if (size === null) {
          // A fill near that position read: settle from the latest one instead.
          if (fs.sent >= first.span.read + SKEW_US) first = { key, net: netSize(positions(), t.symbol), span: ps };
          return null;
        }
        start = { key, size };
      }
    }
    const s = sessionPnl(mine, { sinceUs: since, quote: quoteOf(t.symbol), startSize: start.size, contractSize: unit });
    // What the day still holds is valued at the last print; without one it is not known.
    const last = lastPrint()?.price;
    const openNow = s.open.size === 0 ? 0 : last === undefined ? null : openPnl(s.open, last, unit);
    return { ...s, openNow, total: openNow === null ? null : s.realized - s.fees + openNow };
  });
  const pnlValue = () => {
    const r = pnl();
    return r && 'total' in r ? r : null;
  };
  const pnlUnavailable = () => {
    const r = pnl();
    return r && 'unavailable' in r ? r.unavailable : null;
  };

  const [layout, setLayout] = createSignal<PaneLayout>(() => cfg().layout);
  const shown = (id: PaneId) => layout().visible[id];
  const saveLayout = (next: PaneLayout) => {
    setLayout(next);
    props.setConfig({ layout: next });
  };
  const togglePane = (id: PaneId) => {
    const l = layout();
    saveLayout({ ...l, visible: { ...l.visible, [id]: !l.visible[id] } });
  };

  const [paneHeight, setPaneHeight] = createSignal(400);
  const ladder = createMemo(() => {
    const b = book();
    const v = view();
    if (!b || !v || !shown('book')) return null;
    return buildLadder({ bids: b.bids, asks: b.asks, orders: myOrders(), conditionals: conds(), trades: [], step: v.step, center: v.center, count: Math.ceil(paneHeight() / v.rowHeight) + 3 });
  });
  // Sizes share their decimals, as on the DOM Ladder.
  const sizeDigits = createMemo(() => {
    let min = Infinity;
    for (const r of ladder()?.rows ?? []) for (const v of [r.bid, r.ask, r.myBid, r.myAsk, r.condBuy?.size ?? 0, r.condSell?.size ?? 0]) if (v >= 1e-8 && v < min) min = v;
    return Number.isFinite(min) ? sizeDecimals(min) : 2;
  });
  const exact = (v: number) => (v > 0 && v < 1e-8 ? v.toExponential(1) : formatGrouped(v, sizeDigits(), sizeDigits()));
  // Book volumes compact (2.2K) by default; own orders always with every digit.
  const size = (v: number) => (cfg().compactSizes ? formatShort(v) : exact(v));
  // The own-size columns fit the longest own size and conditional tag (four characters at least).
  const myWidth = createMemo(() => {
    let chars = 4;
    for (const r of ladder()?.rows ?? [])
      for (const [mine, cond] of [[r.myBid, r.condBuy], [r.myAsk, r.condSell]] as const) {
        const parts = ownCellText(mine, cond, exact);
        if (parts.length) chars = Math.max(chars, parts.map((p) => p.text).join(' ').length);
      }
    return Math.min(96, Math.ceil(chars * (rowHeight() >= 16 ? 6.7 : 6.1)) + 10);
  });

  // The spread as a share of the mid price, from the top of the book.
  const spreadText = createMemo((): string | null => {
    const b = book();
    const bid = b?.bids[0]?.[0];
    const ask = b?.asks[0]?.[0];
    if (bid === undefined || ask === undefined || !(ask > bid) || !(bid > 0)) return null;
    const pct = ((ask - bid) / ((ask + bid) / 2)) * 100;
    // Two significant digits: 0.01% on an altcoin, 0.00022% on BTC.
    return `${pct >= 0.01 ? pct.toFixed(2) : Number(pct.toPrecision(2))}%`;
  });
  // A candle's start as a clock label: seconds only when candles are shorter than a minute.
  const clusterTime = (us: number) => {
    const d = new Date(us / 1000);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return cfg().clusterSeconds < 60 ? `${hm}:${String(d.getSeconds()).padStart(2, '0')}` : hm;
  };

  const [hover, setHover] = createSignal<{ row: number; zone: BookZone } | null>(null);
  const bookFrame = createMemo((): BookFrame | null => {
    const l = ladder();
    const v = view();
    if (!l || !v) return null;
    const lp = lastPrint();
    return { view: v, rows: l.rows, bestBid: l.bestBid, bestAsk: l.bestAsk, mid: grid.mid(), last: lp ? printRow(lp, v.step) : null, maxSize: l.maxSize, decimals: decimals(), size, own: exact, spread: spreadText(), myWidth: myWidth(), hover: hover() };
  });
  const clusters = createMemo(() => {
    const s = step();
    return s && shown('cluster') ? clusterCandles(tape().list, cfg().clusterSeconds * 1_000_000, s, MAX_CLUSTER_CANDLES) : { candles: [], maxCell: 0 };
  });
  const clusterFrame = createMemo((): ClusterFrame | null => {
    const v = view();
    return v ? { view: v, ...clusters(), lastPrice: lastPrint()?.price ?? null, volume: cfg().compactSizes ? formatShort : formatVolume, time: clusterTime } : null;
  });
  const ticks = createMemo(() => {
    if (!shown('tick') && !shown('bubble')) return [];
    const t = tape();
    return tickCandles(t.list, t.first, cfg().ticksPerCandle, MAX_TICK_CANDLES);
  });
  const tickFrame = createMemo((): TickFrame | null => {
    const v = view();
    return v ? { view: v, candles: ticks(), lastPrice: lastPrint()?.price ?? null, decimals: decimals() } : null;
  });
  const tapeList = createMemo(() => (shown('tape') ? withGaps(tapeRows(tape().list, cfg().volumeFilter, TAPE_ROWS), tape().gaps, (r) => r.trade.ts_us, true) : []));

  // ---- trading -------------------------------------------------------------------

  const [qty, setQty] = createSignal(() => String(cfg().quantity));
  const leverage = createOrderLeverage({ env: props, target, terms: createLeverageTerms(props.bus, target) });
  const { busy, status, place, cancelRow, cancelAll, closePosition, flatten } = createTradeActions({
    env: props,
    target,
    blocked,
    quantity: () => Number(qty()),
    price,
    position,
    leverage,
  });
  const ladderRow = (row: number): LadderRow | undefined => ladder()?.rows.find((r) => r.index === row);
  const onBook = (kind: Pointer, x: number, y: number, w: number, h: number) => {
    const v = view();
    if (kind === 'leave' || !v) return setHover(null);
    const row = rowAt(v, h, y);
    const zone = bookZoneAt(w, myWidth(), x);
    if (kind === 'move') {
      const cur = hover();
      if (cur?.row !== row || cur.zone !== zone) setHover({ row, zone });
      return;
    }
    if (zone === 'myBid' || zone === 'myAsk') {
      const r = ladderRow(row);
      const ids = (zone === 'myBid' ? r?.myBidIds : r?.myAskIds) ?? [];
      const cond = ((zone === 'myBid' ? r?.condBuy : r?.condSell)?.orders ?? []).map((o) => o.id);
      if (ids.length || cond.length) void cancelRow(ids, cond);
      return;
    }
    void place(zone === 'bid' ? 'buy' : 'sell', 'limit', priceAt(row, v.step));
  };
  const bookTitle = () => {
    const hv = hover();
    const v = view();
    if (!hv || !v) return '';
    const b = blocked();
    const at = price(priceAt(hv.row, v.step));
    if (hv.zone === 'bid' || hv.zone === 'ask') return b ? TRADE_BLOCK_NOTICE[b].title : `Limit ${hv.zone === 'bid' ? 'buy' : 'sell'} at ${at}`;
    const r = ladderRow(hv.row);
    const own = hv.zone === 'myBid' ? r?.myBid : r?.myAsk;
    const cond = (hv.zone === 'myBid' ? r?.condBuy : r?.condSell)?.orders ?? [];
    const parts = [
      ...(own ? [`your ${hv.zone === 'myBid' ? 'buy' : 'sell'} orders at ${at}`] : []),
      ...cond.map((o) => `${conditionalLabel(o, priceText, formatSize)} (kept by the server)`),
    ];
    return parts.length ? `Click to cancel:\n${parts.join('\n')}` : '';
  };

  const onKey = createHotkeyHandler(
    () => props.hotkeys.state.bindings,
    () => ({
      buyMarket: () => void place('buy', 'market'),
      sellMarket: () => void place('sell', 'market'),
      closePosition: () => void closePosition(),
      cancelAll: () => void cancelAll(),
      emergencyFlatten: () => void flatten(),
      toggleFollow,
      recenter: snap,
    }),
  );
  const onKeyDown = (e: KeyboardEvent) => {
    const typing = (e.target as HTMLElement | null)?.closest?.('input, select, textarea');
    const digit = /^Digit([1-5])$/.exec(e.code);
    if (digit && !typing && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      togglePane(PANES[Number(digit[1]) - 1]!.id);
      return;
    }
    onKey(e);
  };

  // ---- layout --------------------------------------------------------------------

  let root: HTMLDivElement | undefined;
  let panesBox: HTMLDivElement | undefined;
  // A click keeps the focus on the widget, never on a button: a focused button
  // would also be pressed by Space or Enter, the keys of other actions.
  const keepFocus = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest('input, select')) return;
    if (!el.closest('[draggable="true"], [data-pm-divider]')) e.preventDefault();
    root?.focus({ preventScroll: true });
  };

  let dragged: PaneId | null = null;
  const startResize = (left: PaneId, right: PaneId, e: PointerEvent) => {
    const box = panesBox;
    const handle = e.currentTarget as HTMLElement;
    if (!box) return;
    e.preventDefault();
    const l = layout();
    const portions = visiblePanes(l).reduce((sum, id) => sum + l.widths[id], 0);
    const pxPerPortion = Math.max(1, box.clientWidth) / Math.max(1, portions);
    const startX = e.clientX;
    const start = l.widths;
    handle.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      const d = Math.round(((ev.clientX - startX) / pxPerPortion) * 10) / 10;
      setLayout((cur) => ({ ...cur, widths: resizePanes(start, left, right, d) }));
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      props.setConfig({ layout: layout() });
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };

  // ---- view ----------------------------------------------------------------------

  const working = () => myOrders().length;
  const accountError = () => ordersH()?.error() ?? positionsH()?.error() ?? fillsH()?.error() ?? null;
  const tradeTitle = (label: string, combo: string | null | undefined) => {
    const b = blocked();
    return b ? TRADE_BLOCK_NOTICE[b].title : withHotkey(label, combo);
  };
  const keys = () => props.hotkeys.state.bindings;
  const chip = 'rounded border border-terminal-border px-1.5 py-0.5 text-terminal-muted hover:bg-terminal-accent/30';
  const select = 'cursor-pointer rounded border border-terminal-border bg-transparent px-0.5 py-0.5 text-terminal-muted outline-none hover:text-terminal-text';

  const pane = (id: PaneId): JSX.Element => {
    switch (id) {
      case 'book':
        return <PaneCanvas pane="book" frame={bookFrame} draw={drawBook} onPointer={onBook} title={bookTitle()} busy={busy()} />;
      case 'cluster':
        return <PaneCanvas pane="cluster" frame={clusterFrame} draw={(ctx, w, h, f, c) => f && drawClusters(ctx, w, h, f, c)} />;
      case 'tick':
        return <PaneCanvas pane="tick" frame={tickFrame} draw={(ctx, w, h, f, c) => f && drawTicks(ctx, w, h, f, c)} />;
      case 'bubble':
        return <PaneCanvas pane="bubble" frame={tickFrame} draw={(ctx, w, h, f, c) => f && drawBubbles(ctx, w, h, f, c)} />;
      case 'tape':
        return (
          <div class="flex h-full min-w-0 flex-col text-[11px]" data-pm-pane="tape">
            <div class="flex shrink-0 items-center gap-1 border-b border-terminal-border px-1 py-0.5 text-[10px] text-terminal-muted">
              <span class="flex-1">Time</span>
              <span class="w-20 text-right">Price</span>
              <span class="w-16 text-right">Size</span>
            </div>
            <div class="min-h-0 flex-1 overflow-y-auto font-mono">
              <For each={tapeList()} fallback={<div class="p-2 text-center text-terminal-muted">No prints{cfg().volumeFilter ? ` of ${formatSize(cfg().volumeFilter)} or more` : ''}</div>}>
                {(r) =>
                  isGap(r) ? (
                    <div class="h-4">
                      <TapeGapLine gap={r} />
                    </div>
                  ) : (
                    <div
                      class="flex items-center gap-1 px-1 leading-4"
                      style={{ color: r.trade.side === 'buy' ? 'var(--price-up)' : 'var(--price-down)' }}
                      data-pm-print=""
                    >
                      <span
                        class="flex-1 truncate text-terminal-muted"
                        title={formatClock(r.trade.ts_us, { tz: props.prefs.state.tz, precision: tapeH()?.tradePrecision(r.trade) ?? 'ms', unit: props.prefs.state.time_unit })}
                      >
                        {formatClock(r.trade.ts_us, { tz: props.prefs.state.tz, precision: 's' })}
                      </span>
                      <span class="w-20 text-right">{r.trade.price.toFixed(printDecimals())}</span>
                      <span class="w-16 text-right">{formatSize(r.amount)}</span>
                    </div>
                  )
                }
              </For>
            </div>
          </div>
        );
    }
  };

  const drawnMarket = () => shownMarket(props, bookH()?.error());
  return (
    <div
      ref={(el) => (root = el)}
      class="flex h-full w-full flex-col text-xs outline-none"
      tabindex={0}
      onKeyDown={onKeyDown}
      onMouseDown={keepFocus}
      data-pm-scalper=""
    >
      <Show when={drawnMarket() && bookH()?.error()}>{(err) => <WidgetErrorLine message={err().message} />}</Show>
      <Show when={drawnMarket()} fallback={<NoMarket instrument={props.instrument()} signIn="Sign in to view the order book" />}>
        {(inst) => (
          <>
            <Show when={cfg().showHeader}>
              <div class="mb-1 flex shrink-0 flex-wrap items-center gap-1.5 whitespace-nowrap" data-pm-scalper-header="">
                <span class="font-medium text-terminal-text">{inst().symbol}</span>
                <Show when={sandbox()}>
                  <SandboxMark />
                </Show>
                <span class="font-mono text-terminal-text" title="Last print">
                  {lastPrint() ? lastPrint()!.price.toFixed(printDecimals()) : '—'}
                </span>
                <button
                  type="button"
                  tabindex={-1}
                  onClick={toggleFollow}
                  title={`${withHotkey('Follow mode', keys().toggleFollow)}: auto keeps the market in the middle`}
                  class={['flex items-center gap-1', chip]}
                  data-pm-follow={follow()}
                >
                  <Icon icon={follow() === 'auto' ? Crosshair : follow() === 'locked' ? Lock : MoveVertical} size={11} />
                  {follow()}
                </button>
                <button type="button" tabindex={-1} onClick={snap} title={withHotkey('Back to the market', keys().recenter)} aria-label="Back to the market" class={chip}>
                  <Icon icon={LocateFixed} size={11} />
                </button>
                <Show when={tick()}>
                  {(t) => (
                    <select
                      aria-label="Price step"
                      title="Price step (Ctrl+wheel)"
                      value={ownMultiplier() === null ? 'auto' : String(ownMultiplier())}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        grid.chooseMultiplier(v === 'auto' ? null : Number(v));
                      }}
                      class={[select, 'font-mono']}
                    >
                      <option value="auto" class="bg-terminal-widget text-terminal-text" selected={ownMultiplier() === null}>
                        {`auto ${formatStep(t() * (autoStep() ?? 1))}`}
                      </option>
                      <For each={GROUP_MULTIPLIERS}>
                        {(m) => (
                          <option value={String(m)} class="bg-terminal-widget text-terminal-text" selected={m === ownMultiplier()}>
                            {formatStep(t() * m)}
                          </option>
                        )}
                      </For>
                    </select>
                  )}
                </Show>
                <div class="flex items-center gap-0.5" role="group" aria-label="Panes">
                  <For each={layout().order}>
                    {(id) => {
                      const info = PANES.find((p) => p.id === id)!;
                      const n = PANES.indexOf(info) + 1;
                      return (
                        <span
                          role="button"
                          draggable="true"
                          aria-pressed={layout().visible[id] ? 'true' : 'false'}
                          title={`${info.title}. Click or press ${n} to show or hide, drag to move.`}
                          class={[
                            'cursor-pointer select-none rounded px-1.5 py-0.5',
                            layout().visible[id] ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:bg-terminal-accent/30',
                          ]}
                          data-pm-pane-chip={id}
                          onClick={() => togglePane(id)}
                          onDragStart={(e) => {
                            dragged = id;
                            e.dataTransfer?.setData('text/plain', id);
                            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragOver={(e) => {
                            if (!dragged || dragged === id) return;
                            e.preventDefault();
                            const from = dragged;
                            setLayout((l) => ({ ...l, order: reorderPanes(l.order, from, id) }));
                          }}
                          onDrop={(e) => e.preventDefault()}
                          onDragEnd={() => {
                            if (dragged) props.setConfig({ layout: layout() });
                            dragged = null;
                          }}
                        >
                          {info.label}
                        </span>
                      );
                    }}
                  </For>
                </div>
                <div class="flex-1" />
                <Show when={shown('cluster')}>
                  <select
                    aria-label="Cluster length"
                    title="Length of a cluster candle"
                    value={String(cfg().clusterSeconds)}
                    onChange={(e) => props.setConfig({ clusterSeconds: Number(e.currentTarget.value) })}
                    class={select}
                  >
                    <For each={CLUSTER_SECONDS}>
                      {(s) => (
                        <option value={String(s)} class="bg-terminal-widget text-terminal-text" selected={s === cfg().clusterSeconds}>
                          {clusterLabel(s)}
                        </option>
                      )}
                    </For>
                  </select>
                </Show>
                <Show when={shown('tick') || shown('bubble')}>
                  <select
                    aria-label="Prints per tick candle"
                    title="Prints per tick candle (Ticks and Bubbles)"
                    value={String(cfg().ticksPerCandle)}
                    onChange={(e) => props.setConfig({ ticksPerCandle: Number(e.currentTarget.value) })}
                    class={select}
                  >
                    <For each={TICKS_PER_CANDLE}>
                      {(n) => (
                        <option value={String(n)} class="bg-terminal-widget text-terminal-text" selected={n === cfg().ticksPerCandle}>
                          {`${n} ticks`}
                        </option>
                      )}
                    </For>
                  </select>
                </Show>
                <label class="flex items-center gap-1 text-terminal-muted">
                  qty
                  <input
                    value={qty()}
                    inputmode="decimal"
                    aria-label="Order quantity"
                    onInput={(e) => setQty(e.currentTarget.value)}
                    onChange={(e) => {
                      const v = Number(e.currentTarget.value);
                      if (v > 0 && Number.isFinite(v)) props.setConfig({ quantity: v });
                      else setQty(String(cfg().quantity));
                    }}
                    class="w-16 rounded border border-terminal-border bg-terminal-accent/30 px-1 py-0.5 text-terminal-text outline-none"
                  />
                </label>
                <For each={cfg().presets}>
                  {(p) => (
                    <button
                      type="button"
                      tabindex={-1}
                      title={`Order size ${p}`}
                      aria-pressed={p === cfg().quantity ? 'true' : 'false'}
                      class={['rounded border px-1.5 py-0.5 font-mono', p === cfg().quantity ? 'border-terminal-text text-terminal-text' : 'border-terminal-border text-terminal-muted hover:text-terminal-text']}
                      onClick={() => {
                        setQty(String(p));
                        props.setConfig({ quantity: p });
                      }}
                    >
                      {formatShort(p)}
                    </button>
                  )}
                </For>
                <LeverageInput leverage={leverage} />
                <button
                  type="button"
                  tabindex={-1}
                  class={['rounded bg-[var(--price-up)] px-2 py-0.5 text-[var(--price-up-ink,#fff)] hover:opacity-90', { 'opacity-40': !!blocked() }]}
                  aria-disabled={blocked() ? 'true' : undefined}
                  title={tradeTitle('Buy at market', keys().buyMarket)}
                  onClick={() => void place('buy', 'market')}
                >
                  Buy
                </button>
                <button
                  type="button"
                  tabindex={-1}
                  class={['rounded bg-[var(--price-down)] px-2 py-0.5 text-[var(--price-down-ink,#fff)] hover:opacity-90', { 'opacity-40': !!blocked() }]}
                  aria-disabled={blocked() ? 'true' : undefined}
                  title={tradeTitle('Sell at market', keys().sellMarket)}
                  onClick={() => void place('sell', 'market')}
                >
                  Sell
                </button>
                <button
                  type="button"
                  tabindex={-1}
                  class={[chip, 'px-2', { 'opacity-40': !!blocked() }]}
                  aria-disabled={blocked() ? 'true' : undefined}
                  title={tradeTitle(`Cancel all orders of ${inst().symbol}`, keys().cancelAll)}
                  onClick={() => void cancelAll()}
                >
                  Cancel all
                </button>
              </div>
            </Show>

            <div class="mb-1 flex shrink-0 items-center gap-3 whitespace-nowrap text-[10px] text-terminal-muted" data-pm-scalper-status="">
              <Show when={!cfg().showHeader && sandbox()}>
                <SandboxMark />
              </Show>
              <span>
                {inst().exchange} · {inst().market} · step {step() ? formatStep(step()) : '—'}
                <Show when={spreadText()}>{(s) => <> · spread {s()}</>}</Show>
              </span>
              <Show when={target()}>
                <span>{working()} working</span>
              </Show>
              <Show when={conds().length}>
                <span class="text-sky-400" title={conds().map((o) => conditionalLabel(o, priceText, formatSize)).join('\n')} data-pm-conditional-count="">
                  {conds().length} on the server
                </span>
              </Show>
              <Show when={blocked()}>{(b) => <span class="text-amber-400">{b() === 'account' ? 'no account: view only' : 'no instrument: view only'}</span>}</Show>
              <Show when={accountError()}>{(e) => <span class="truncate text-amber-400" title={e().message}>{e().message}</span>}</Show>
              <Show when={status()}>{(s) => <span class="truncate text-terminal-text">{s()}</span>}</Show>
              <span class="ml-auto truncate">{hotkeyHint(keys())} · 1-5 panes</span>
            </div>

            <PanesArea ref={(el) => (panesBox = el)} onWheel={grid.onWheel} onHeight={setPaneHeight}>
              <Show
                when={visiblePanes(layout()).length > 0}
                fallback={<div class="flex flex-1 items-center justify-center text-terminal-muted">Every pane is hidden: press 1 to 5 or use the chips above.</div>}
              >
                <For each={visiblePanes(layout())}>
                  {(id, i) => (
                    <>
                      <Show when={i() > 0}>
                        <div
                          class="w-1 shrink-0 cursor-col-resize bg-terminal-border/40 hover:bg-terminal-border"
                          data-pm-divider=""
                          onPointerDown={(e) => startResize(visiblePanes(layout())[i() - 1]!, id, e)}
                        />
                      </Show>
                      <div class="h-full min-w-0" style={{ flex: `${layout().widths[id]} 1 0%` }}>
                        {pane(id)}
                      </div>
                    </>
                  )}
                </For>
              </Show>
            </PanesArea>

            <Show when={cfg().showBottomBar && (cfg().bottom.position || cfg().bottom.pnl)}>
              <div class="mt-1 flex shrink-0 gap-1 text-[11px]" data-pm-scalper-bottom="">
                <Show when={cfg().bottom.position}>
                  <Section title="Position">
                    <Show when={inst().market !== 'spot'} fallback={<span class="text-terminal-muted">spot: no position, {working()} working</span>}>
                      <Show when={position()} fallback={<span class="text-terminal-muted">flat · {working()} working</span>}>
                        {(p) => (
                          <div class="flex flex-wrap items-baseline gap-2">
                            <span style={{ color: p().side === 'long' ? 'var(--price-up)' : 'var(--price-down)' }}>
                              {p().side} {formatSize(p().contracts)}
                            </span>
                            <span class="text-terminal-muted">entry {p().entry_price !== null ? p().entry_price!.toFixed(Math.max(printDecimals(), decimalsOf(p().entry_price!, 8))) : '—'}</span>
                            <Show when={unrealized() !== null} fallback={<span class="text-terminal-muted">open —</span>}>
                              <Money label="open" value={unrealized()!} />
                            </Show>
                            <button
                              type="button"
                              tabindex={-1}
                              class={[chip, 'px-2']}
                              title={tradeTitle('Close the position at market', keys().closePosition)}
                              onClick={() => void closePosition()}
                            >
                              Close
                            </button>
                          </div>
                        )}
                      </Show>
                    </Show>
                  </Section>
                </Show>
                <Show when={cfg().bottom.pnl}>
                  <Section title="P&L today">
                    <Show
                      when={pnlValue()}
                      fallback={
                        <span class="text-terminal-muted">{pnlUnavailable() ? `P&L ${pnlUnavailable()}` : target() ? 'Reading your fills...' : 'Pick an account to see your P&L'}</span>
                      }
                    >
                      {(s) => (
                        <div class="flex flex-wrap items-baseline gap-x-2" data-pm-pnl="">
                          <Show when={s().total !== null} fallback={<span class="text-[13px] font-medium text-terminal-muted" title="No price yet for what today opened">—</span>}>
                            <Money value={s().total!} strong />
                          </Show>
                          <Money label="realized" value={s().realized} />
                          <Show when={s().openNow !== null} fallback={<span class="text-terminal-muted">open —</span>}>
                            <Money label="open" value={s().openNow!} />
                          </Show>
                          <span class="text-terminal-muted">fees {s().fees.toFixed(2)}</span>
                          <span class="text-terminal-muted">
                            {s().fills} fills · {s().closes ? `${Math.round((s().wins / s().closes) * 100)}% won` : 'no closes'}
                          </span>
                          <Show when={s().otherFees.length}>
                            <span class="text-amber-400" title="Fees paid in these currencies are not in the total">+ fees in {s().otherFees.join(', ')}</span>
                          </Show>
                          <Show when={s().carried || s().carriedSize}>
                            <span class="text-amber-400" title="A position opened before today has no entry here: its fills and its open P&L are not in today's total">
                              older position not counted{s().carried ? ` (${s().carried} fills)` : ''}
                            </span>
                          </Show>
                        </div>
                      )}
                    </Show>
                  </Section>
                </Show>
              </div>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <div class="min-w-0 flex-1 rounded border border-terminal-border/60 px-2 py-1">
      <div class="text-[10px] text-terminal-muted">{props.title}</div>
      {props.children}
    </div>
  );
}

function Money(props: { label?: string; value: number; strong?: boolean }) {
  return (
    <span class={props.strong ? 'text-[13px] font-medium' : undefined} style={{ color: props.value >= 0 ? 'var(--price-up)' : 'var(--price-down)' }}>
      {props.label ? `${props.label} ` : ''}
      {props.value >= 0 ? '+' : '-'}
      {Math.abs(props.value).toFixed(2)}
    </span>
  );
}

/**
 * The panes' row. Its own component, so the wheel listener and the size
 * observer attach when it mounts (the widget can get its instrument later).
 * The wheel listener is not passive, so Ctrl+wheel does not zoom the page.
 */
function PanesArea(props: { ref: (el: HTMLDivElement) => void; onWheel: (e: WheelEvent) => void; onHeight: (h: number) => void; children: JSX.Element }) {
  let el: HTMLDivElement | undefined;
  onSettled(() => {
    const box = el;
    if (!box) return;
    const wheel = (e: WheelEvent) => props.onWheel(e);
    box.addEventListener('wheel', wheel, { passive: false });
    const ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            const r = entries[0]?.contentRect;
            if (r && r.height > 0) props.onHeight(r.height);
          });
    ro?.observe(box);
    return () => {
      box.removeEventListener('wheel', wheel);
      ro?.disconnect();
    };
  });
  return (
    <div
      ref={(e) => {
        el = e;
        props.ref(e);
      }}
      class="flex min-h-0 flex-1 overflow-hidden rounded border border-terminal-border/60"
      data-pm-panes=""
    >
      {props.children}
    </div>
  );
}

/** A pane's canvas: sized by its box, redrawn when its frame, its size or the theme changes. */
function PaneCanvas<T>(props: {
  pane: PaneId;
  frame: () => T;
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number, frame: T, colors: ScalperColors) => void;
  onPointer?: (kind: Pointer, x: number, y: number, width: number, height: number) => void;
  title?: string;
  busy?: boolean;
}) {
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  let host: HTMLDivElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let colors: { theme: number; value: ScalperColors } | undefined;
  onSettled(() => {
    if (!host || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setSize({ width: r.width, height: r.height });
    });
    ro.observe(host);
    return () => ro.disconnect();
  });
  createEffect(
    () => ({ frame: props.frame(), size: size(), theme: themeVersion() }),
    (d) => {
      if (!canvas || !host || d.size.width === 0 || d.size.height === 0) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      if (colors?.theme !== d.theme) colors = { theme: d.theme, value: readScalperColors(host) };
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(d.size.width * dpr);
      canvas.height = Math.round(d.size.height * dpr);
      canvas.style.width = `${d.size.width}px`;
      canvas.style.height = `${d.size.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      props.draw(ctx, d.size.width, d.size.height, d.frame, colors.value);
    },
  );
  const point = (kind: Pointer, e: MouseEvent) => {
    if (!props.onPointer || !host) return;
    const r = host.getBoundingClientRect();
    props.onPointer(kind, e.clientX - r.left, e.clientY - r.top, r.width, r.height);
  };
  return (
    <div
      ref={(e) => (host = e)}
      class={['relative h-full w-full', { 'cursor-pointer': !!props.onPointer, 'cursor-progress': !!props.busy }]}
      title={props.title || undefined}
      data-pm-pane={props.pane}
      onMouseMove={(e) => point('move', e)}
      onMouseLeave={(e) => point('leave', e)}
      onClick={(e) => point('click', e)}
    >
      <canvas ref={(e) => (canvas = e)} class="absolute inset-0 block" />
    </div>
  );
}
