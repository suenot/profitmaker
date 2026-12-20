import { For, Show, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Crosshair, LocateFixed, Lock, MoveVertical } from 'lucide';
import type { Market, Position } from '@profitmaker/types/contract';
import { createHotkeyHandler } from '../../lib/hotkeyHandler';
import { hotkeyHint, withHotkey } from '../../lib/hotkeys';
import { cancelAndFlatten } from '../../trading/flatten';
import { TRADE_BLOCK_NOTICE, cancelAllOrders, cancelOrder, placeOrder, tradeTarget, type TradeTarget } from '../../trading/orders';
import { Icon } from '../../ui/Icon';
import { useAccountHandle } from '../account';
import type { WidgetEnv } from '../env';
import { formatGrouped, formatSize, sizeDecimals } from '../format';
import { useMarketHandle } from '../market';
import { GROUP_MULTIPLIERS, TICK_SAMPLE_LEVELS, bookTickSize, formatStep, stepDecimals } from '../orderbook/book';
import { NoInstrument, WidgetErrorLine } from '../parts';
import { MAX_ROW_HEIGHT, MIN_ROW_HEIGHT, readDomConfig } from './config';
import { PrintWindow, autoMultiplier, buildLadder, midIndex, stepMultiplier, type LadderRow } from './ladder';

type Follow = 'auto' | 'locked' | 'manual';
type Side = 'buy' | 'sell';

/** Wheel distance (px of deltaY) for one step of the grouping or the row height. */
const WHEEL_NOTCH = 40;
/** Config writes from the wheel wait for it to rest. */
const WHEEL_SAVE_MS = 400;

/**
 * DOM Ladder (React: DomLadderWidget): a fixed price grid with the book,
 * your own orders and recent prints per row, and click-to-trade. A click on a
 * bid cell places a limit buy at that row, an ask cell a limit sell; a click
 * on your own size cancels those orders. The grid sits on multiples of the
 * instrument's tick (grouped by the wheel), follows the market or stays
 * where it was locked, and the shared trading hotkeys work while it has focus.
 *
 * Orders go only to the group's own account and instrument (#208); without
 * them the ladder shows the market and a trade click says what is missing.
 */
export default function DomLadder(props: WidgetEnv) {
  const cfg = createMemo(() => readDomConfig(props.widget().config));
  const bookH = useMarketHandle(props.data, props.instrument, 'orderbook');
  const tapeH = useMarketHandle(props.data, props.instrument, 'trades');
  const book = () => bookH()?.book() ?? null;

  const trade = createMemo(() => tradeTarget(props.group()));
  const target = (): TradeTarget | null => {
    const t = trade();
    return 'target' in t ? t.target : null;
  };
  const blocked = () => {
    const t = trade();
    return 'block' in t ? t.block : null;
  };
  const ordersH = useAccountHandle(props.data, () => {
    const t = target();
    return t ? { account_id: t.account_id, exchange: t.exchange, market: t.market, type: 'orders' as const, symbol: t.symbol } : null;
  });
  const positionsH = useAccountHandle(props.data, () => {
    const t = target();
    return t && t.market !== 'spot' ? { account_id: t.account_id, exchange: t.exchange, market: t.market, type: 'positions' as const, symbol: t.symbol } : null;
  });
  const myOrders = createMemo(() => {
    const t = target();
    return t ? (ordersH()?.orders()?.orders ?? []).filter((o) => o.symbol === t.symbol && o.status === 'open') : [];
  });
  const position = createMemo((): Position | null => {
    const t = target();
    return t ? ((positionsH()?.positions()?.positions ?? []).find((p) => p.symbol === t.symbol && p.contracts > 0) ?? null) : null;
  });

  // ---- grid ------------------------------------------------------------------

  const instKey = () => {
    const i = props.instrument();
    return i ? [i.exchange, i.market, i.symbol].join('|') : '';
  };
  // The tick only shrinks as finer gaps show up, per instrument, so rows do not jump.
  let tickState: { key: string; tick: number } | null = null;
  const tick = createMemo((): number | undefined => {
    const key = instKey();
    const b = book();
    if (!key) return undefined;
    const prev = tickState?.key === key ? tickState.tick : undefined;
    if (!b) return prev;
    const prices = [...b.bids.slice(0, TICK_SAMPLE_LEVELS), ...b.asks.slice(0, TICK_SAMPLE_LEVELS)].map((l) => l[0]);
    if (prices.length === 0) return prev;
    const next = bookTickSize(prices, prev);
    tickState = { key, tick: next };
    return next;
  });
  // The automatic grouping is picked once per instrument, from the first book.
  let autoState: { key: string; multiplier: number } | null = null;
  const autoStep = createMemo((): number | undefined => {
    const key = instKey();
    if (autoState?.key === key) return autoState.multiplier;
    const t = tick();
    const b = book();
    if (!t || !b || (b.bids.length === 0 && b.asks.length === 0)) return undefined;
    autoState = { key, multiplier: autoMultiplier(t, b.bids, b.asks) };
    return autoState.multiplier;
  });
  // Wheel changes show at once and reach the config when the wheel rests.
  const [ownMultiplier, setOwnMultiplier] = createSignal<number | null>(() => cfg().stepMultiplier);
  const [rowHeight, setRowHeight] = createSignal(() => cfg().rowHeight);
  const multiplier = () => ownMultiplier() ?? autoStep() ?? 1;
  const step = createMemo(() => {
    const t = tick();
    return t ? Number((t * multiplier()).toPrecision(12)) : 0;
  });
  const decimals = () => stepDecimals(step() || 1);
  const price = (p: number) => p.toFixed(decimals());

  const [follow, setFollow] = createSignal<Follow>('auto');
  /** The price in the middle while the grid does not follow the market. */
  const [anchor, setAnchor] = createSignal<number | null>(null);
  const mid = createMemo(() => {
    const b = book();
    const s = step();
    return b && s ? midIndex(b.bids, b.asks, s) : null;
  });
  const center = () => {
    const s = step();
    const a = anchor();
    return follow() !== 'auto' && a !== null && s ? Math.round(a / s) : mid();
  };
  const centerPrice = () => {
    const c = center();
    return c === null ? null : c * step();
  };
  const toggleFollow = () => {
    if (follow() === 'auto') {
      setAnchor(centerPrice());
      setFollow('locked');
    } else {
      setAnchor(null);
      setFollow('auto');
    }
  };
  const snap = () => {
    setAnchor(null);
    setFollow('auto');
  };

  // The volume window keeps its own prints, per instrument (see PrintWindow).
  let prints: { key: string; window: PrintWindow } | null = null;
  const recent = createMemo(() => {
    const key = instKey();
    const tape = tapeH()?.trades() ?? [];
    if (prints?.key !== key) prints = { key, window: new PrintWindow() };
    return [...prints.window.ingest(tape)];
  });
  const [height, setHeight] = createSignal(400);
  const rowCount = () => Math.max(5, Math.floor(height() / rowHeight()));
  const ladder = createMemo(() => {
    const b = book();
    const s = step();
    const c = center();
    if (!b || !s || c === null) return null;
    return buildLadder({ bids: b.bids, asks: b.asks, orders: myOrders(), trades: recent(), step: s, center: c, count: rowCount() });
  });

  // Sizes in a column share their decimals, so they line up: enough for the
  // smallest size on screen (two significant digits, at most eight); below
  // 1e-8 a size prints in exponent form rather than as zero.
  const digits = (values: (r: LadderRow) => number[]) => {
    const l = ladder();
    let min = Infinity;
    for (const r of l?.rows ?? []) for (const v of values(r)) if (v >= 1e-8 && v < min) min = v;
    return Number.isFinite(min) ? sizeDecimals(min) : 2;
  };
  const bookDigits = createMemo(() => digits((r) => [r.bid, r.ask, r.myBid, r.myAsk]));
  const volDigits = createMemo(() => digits((r) => [r.traded]));
  const fixed = (v: number, d: number) => (v > 0 && v < 1e-8 ? v.toExponential(1) : formatGrouped(v, d, d));
  const size = (v: number) => fixed(v, bookDigits());

  // ---- trading -----------------------------------------------------------------

  const trader = { bus: props.bus, data: props.data };
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal<string | null>(null);
  // One order, cancel or close at a time; the emergency key has its own lock,
  // so a hanging order request cannot hold it back.
  const locks = { normal: false, emergency: false };
  const [qty, setQty] = createSignal(() => String(cfg().quantity));

  const notifyBlocked = () => {
    const b = blocked() ?? 'account';
    props.notify({ type: 'warning', title: TRADE_BLOCK_NOTICE[b].title, message: TRADE_BLOCK_NOTICE[b].hint });
  };

  async function act(what: string, run: (t: TradeTarget) => Promise<string>, lock: keyof typeof locks = 'normal') {
    const t = target();
    if (!t) return notifyBlocked();
    if (locks[lock]) return;
    locks[lock] = true;
    setBusy(true);
    try {
      setStatus(await run(t));
    } catch (err) {
      setStatus(`${what} failed`);
      props.notify({ type: 'error', title: `${what} failed`, message: err instanceof Error ? err.message : String(err) });
    } finally {
      locks[lock] = false;
      setBusy(locks.normal || locks.emergency);
    }
  }

  const place = (side: Side, type: 'limit' | 'market', at?: number) =>
    act(`${side === 'buy' ? 'Buy' : 'Sell'} ${type}`, async (t) => {
      const amount = Number(qty());
      if (!(amount > 0)) throw new Error('Set a positive quantity first.');
      const o = await placeOrder(trader, { ...t, side, type, amount, ...(type === 'limit' && at !== undefined ? { price: at } : {}) });
      return `${side} ${type} ${formatSize(amount)}${at !== undefined ? ` @ ${price(at)}` : ''}: ${o.status}`;
    });

  const cancelRow = (ids: readonly string[]) =>
    act('Cancel', async (t) => {
      const failed: string[] = [];
      for (const id of ids) {
        try {
          await cancelOrder(trader, { account_id: t.account_id, exchange: t.exchange, market: t.market, symbol: t.symbol, order_id: id });
        } catch (err) {
          failed.push(err instanceof Error ? err.message : String(err));
        }
      }
      if (failed.length === ids.length) throw new Error(failed[0] ?? 'Not canceled.');
      if (failed.length) props.notify({ type: 'error', title: `${failed.length} of ${ids.length} not canceled`, message: failed[0] });
      return `${ids.length - failed.length} canceled`;
    });

  const cancelAll = () =>
    act('Cancel all', async (t) => {
      const r = await cancelAllOrders(trader, t);
      if (r.failed.length) props.notify({ type: 'error', title: `${r.failed.length} orders not canceled`, message: r.failed[0]?.message });
      return `${r.canceled.length} canceled`;
    });

  const closePosition = () =>
    act('Close', async (t) => {
      if (t.market === 'spot') return 'spot: no position to close';
      const p = position();
      if (!p) return 'flat: nothing to close';
      await placeOrder(trader, { ...t, side: p.side === 'long' ? 'sell' : 'buy', type: 'market', amount: p.contracts, reduce_only: true });
      return `close ${formatSize(p.contracts)}: sent`;
    });

  const flatten = () =>
    act(
      'Flatten',
      async (t) => {
        const r = await cancelAndFlatten(trader, t);
        if (!r.ok) throw new Error(r.message ?? 'The final state is unknown.');
        return r.flattened ? `${r.canceled} canceled, ${formatSize(r.flattened)} closed` : `${r.canceled} canceled, flat`;
      },
      'emergency',
    );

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

  // ---- wheel -------------------------------------------------------------------

  let root: HTMLDivElement | undefined;
  // A mouse click keeps the focus on the ladder, never on a trade button: a
  // focused button would also be pressed by Space or Enter, the keys of other
  // actions. Trade buttons are out of the tab order for the same reason.
  const keepFocus = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('input, select')) return;
    e.preventDefault();
    root?.focus({ preventScroll: true });
  };

  let acc = { step: 0, height: 0, pan: 0 };
  let save: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(save));
  const saveLater = () => {
    clearTimeout(save);
    save = setTimeout(() => props.setConfig({ stepMultiplier: ownMultiplier(), rowHeight: rowHeight() }), WHEEL_SAVE_MS);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // Shift+wheel scrolls sideways on macOS: the delta comes in deltaX.
    const d = e.deltaY || e.deltaX;
    if (e.ctrlKey || e.metaKey) {
      acc.step += d;
      if (Math.abs(acc.step) < WHEEL_NOTCH) return;
      setOwnMultiplier(stepMultiplier(multiplier(), acc.step < 0 ? 1 : -1));
      acc = { ...acc, step: 0 };
      saveLater();
    } else if (e.shiftKey) {
      acc.height += d;
      if (Math.abs(acc.height) < WHEEL_NOTCH) return;
      setRowHeight((h) => Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, h + (acc.height < 0 ? 1 : -1))));
      acc = { ...acc, height: 0 };
      saveLater();
    } else {
      const c = centerPrice();
      if (c === null) return;
      acc.pan += d;
      const rows = Math.trunc(acc.pan / rowHeight());
      if (!rows) return;
      acc.pan -= rows * rowHeight();
      setAnchor((anchor() ?? c) - rows * step());
      if (follow() === 'auto') setFollow('manual');
    }
  };

  // ---- view ----------------------------------------------------------------------

  const working = () => myOrders().length;
  const accountError = () => ordersH()?.error() ?? positionsH()?.error() ?? null;
  const market = (): Market | null => props.instrument()?.market ?? null;
  const cellTitle = (side: Side, row: LadderRow) => {
    const b = blocked();
    return b ? TRADE_BLOCK_NOTICE[b].title : `Limit ${side} at ${price(row.price)}`;
  };
  const tradeButton = 'rounded px-2 py-0.5 text-white';

  return (
    <div
      ref={(el) => (root = el)}
      class="flex h-full w-full flex-col text-xs outline-none"
      tabindex={0}
      onKeyDown={(e) => onKey(e)}
      onMouseDown={keepFocus}
      data-pm-dom=""
      data-pm-differs="dom-ladder"
    >
      <Show when={bookH()?.error()}>{(err) => <WidgetErrorLine message={err().message} />}</Show>
      <Show when={props.instrument()} fallback={<NoInstrument />}>
        {(inst) => (
          <>
            <div class="mb-1 flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <span class="font-medium text-terminal-text">{inst().symbol}</span>
              <button
                type="button"
                onClick={toggleFollow}
                title={`${withHotkey('Follow mode', props.hotkeys.state.bindings.toggleFollow)}: auto keeps the market in the middle`}
                class="flex items-center gap-1 rounded border border-terminal-border px-1.5 py-0.5 text-terminal-muted hover:bg-terminal-accent/30"
                data-pm-follow={follow()}
              >
                <Icon icon={follow() === 'auto' ? Crosshair : follow() === 'locked' ? Lock : MoveVertical} size={11} />
                {follow()}
              </button>
              <button
                type="button"
                onClick={snap}
                title={withHotkey('Back to the market', props.hotkeys.state.bindings.recenter)}
                aria-label="Back to the market"
                class="rounded border border-terminal-border px-1.5 py-0.5 text-terminal-muted hover:bg-terminal-accent/30"
              >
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
                      const m = v === 'auto' ? null : Number(v);
                      setOwnMultiplier(m);
                      props.setConfig({ stepMultiplier: m });
                    }}
                    class="cursor-pointer rounded border border-terminal-border bg-transparent px-0.5 py-0.5 font-mono text-terminal-muted outline-none hover:text-terminal-text"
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
              <div class="flex-1" />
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
              <button
                type="button"
                tabindex={-1}
                class={[tradeButton, 'bg-[var(--pm-book-bid-text)] hover:opacity-90', { 'opacity-40': !!blocked() }]}
                aria-disabled={blocked() ? 'true' : undefined}
                title={blocked() ? TRADE_BLOCK_NOTICE[blocked()!].title : withHotkey('Buy at market', props.hotkeys.state.bindings.buyMarket)}
                onClick={() => void place('buy', 'market')}
              >
                Buy
              </button>
              <button
                type="button"
                tabindex={-1}
                class={[tradeButton, 'bg-[var(--pm-book-ask-text)] hover:opacity-90', { 'opacity-40': !!blocked() }]}
                aria-disabled={blocked() ? 'true' : undefined}
                title={blocked() ? TRADE_BLOCK_NOTICE[blocked()!].title : withHotkey('Sell at market', props.hotkeys.state.bindings.sellMarket)}
                onClick={() => void place('sell', 'market')}
              >
                Sell
              </button>
              <button
                type="button"
                tabindex={-1}
                class={['rounded border border-terminal-border px-2 py-0.5 text-terminal-muted hover:bg-terminal-accent/30', { 'opacity-40': !!blocked() }]}
                aria-disabled={blocked() ? 'true' : undefined}
                title={blocked() ? TRADE_BLOCK_NOTICE[blocked()!].title : withHotkey(`Cancel all orders of ${inst().symbol}`, props.hotkeys.state.bindings.cancelAll)}
                onClick={() => void cancelAll()}
              >
                Cancel all
              </button>
            </div>

            <div class="mb-1 flex shrink-0 items-center gap-3 whitespace-nowrap text-[10px] text-terminal-muted" data-pm-dom-status="">
              <span>
                {inst().exchange} · {inst().market}
              </span>
              <Show when={market() !== 'spot'}>
                <Show when={position()} fallback={<span>flat</span>}>
                  {(p) => (
                    <span style={{ color: p().side === 'long' ? 'var(--pm-book-bid-text)' : 'var(--pm-book-ask-text)' }}>
                      {p().side} {formatSize(p().contracts)}
                      {p().entry_price !== null ? ` @ ${price(p().entry_price!)}` : ''}
                      {p().unrealized_pnl !== null ? ` · PnL ${p().unrealized_pnl! >= 0 ? '+' : ''}${p().unrealized_pnl!.toFixed(2)}` : ''}
                    </span>
                  )}
                </Show>
              </Show>
              <Show when={target()}>
                <span>{working()} working</span>
              </Show>
              <Show when={blocked()}>{(b) => <span class="text-amber-400">{b() === 'account' ? 'no account: view only' : 'no instrument: view only'}</span>}</Show>
              <Show when={accountError()}>{(e) => <span class="truncate text-amber-400" title={e().message}>{e().message}</span>}</Show>
              <Show when={status()}>{(s) => <span class="truncate text-terminal-text">{s()}</span>}</Show>
              <span class="ml-auto truncate">{hotkeyHint(props.hotkeys.state.bindings)}</span>
            </div>

            <div class="flex shrink-0 items-center border-b border-terminal-border px-1 py-0.5 text-[10px] text-terminal-muted">
              <div class="w-12 text-right">My</div>
              <div class="flex-1 pr-1 text-right">Bid</div>
              <div class="w-24 text-center">Price</div>
              <div class="flex-1 pl-1">Ask</div>
              <div class="w-12">My</div>
              <div class="w-14 text-right">Vol</div>
            </div>

            <LadderArea busy={busy()} onWheel={onWheel} onHeight={setHeight}>
              <Show
                when={ladder()}
                fallback={
                  <div class="flex h-full items-center justify-center text-terminal-muted">
                    {bookH()?.status() === 'connecting' ? 'Loading the order book...' : 'Waiting for the order book...'}
                  </div>
                }
              >
                {(l) => (
                  <For each={l().rows} keyed={false}>
                    {(row) => {
                      const inSpread = () => {
                        const { bestBid, bestAsk } = l();
                        return bestBid !== null && bestAsk !== null && row().index > bestBid && row().index < bestAsk;
                      };
                      const isLast = () => l().last === row().index;
                      const above = () => {
                        const m = mid();
                        return m !== null && row().index > m;
                      };
                      const share = (v: number, max: number) => (max > 0 ? Math.min(100, (v / max) * 100) : 0);
                      return (
                        <div
                          class={['flex items-center border-b border-terminal-border/10 px-1', { 'bg-terminal-accent/20': inSpread() }]}
                          style={{ height: `${rowHeight()}px` }}
                          data-pm-price={row().price}
                        >
                          <button
                            type="button"
                            tabindex={-1}
                            class="h-full w-12 text-right text-[10px] text-amber-400 disabled:cursor-default"
                            disabled={!row().myBid}
                            title={row().myBid ? `Cancel your buy orders at ${price(row().price)}` : undefined}
                            data-pm-cell="my-bid"
                            onClick={() => void cancelRow(row().myBidIds)}
                          >
                            {row().myBid ? size(row().myBid) : ''}
                          </button>
                          <button
                            type="button"
                            tabindex={-1}
                            class={['group relative h-full flex-1 pr-1 text-right', { 'cursor-not-allowed': !!blocked() }]}
                            title={cellTitle('buy', row())}
                            data-pm-cell="bid"
                            onClick={() => void place('buy', 'limit', row().price)}
                          >
                            <span
                              aria-hidden="true"
                              class="absolute inset-y-0 right-0 group-hover:brightness-150"
                              style={{ width: `${share(row().bid, l().maxSize)}%`, background: 'var(--pm-book-bid-bar)' }}
                            />
                            <span class="relative font-mono" style={{ color: 'var(--pm-book-bid-text)' }}>
                              {row().bid ? size(row().bid) : ''}
                            </span>
                          </button>
                          <div
                            class={['w-24 text-center font-mono', { 'font-semibold text-terminal-text': isLast() }]}
                            style={isLast() ? undefined : { color: above() ? 'var(--pm-book-ask-text)' : 'var(--pm-book-bid-text)', opacity: '0.8' }}
                          >
                            {price(row().price)}
                          </div>
                          <button
                            type="button"
                            tabindex={-1}
                            class={['group relative h-full flex-1 pl-1 text-left', { 'cursor-not-allowed': !!blocked() }]}
                            title={cellTitle('sell', row())}
                            data-pm-cell="ask"
                            onClick={() => void place('sell', 'limit', row().price)}
                          >
                            <span
                              aria-hidden="true"
                              class="absolute inset-y-0 left-0 group-hover:brightness-150"
                              style={{ width: `${share(row().ask, l().maxSize)}%`, background: 'var(--pm-book-ask-bar)' }}
                            />
                            <span class="relative font-mono" style={{ color: 'var(--pm-book-ask-text)' }}>
                              {row().ask ? size(row().ask) : ''}
                            </span>
                          </button>
                          <button
                            type="button"
                            tabindex={-1}
                            class="h-full w-12 text-left text-[10px] text-amber-400 disabled:cursor-default"
                            disabled={!row().myAsk}
                            title={row().myAsk ? `Cancel your sell orders at ${price(row().price)}` : undefined}
                            data-pm-cell="my-ask"
                            onClick={() => void cancelRow(row().myAskIds)}
                          >
                            {row().myAsk ? size(row().myAsk) : ''}
                          </button>
                          <div class="relative h-full w-14 text-right">
                            <span aria-hidden="true" class="absolute inset-y-0 right-0 bg-terminal-muted/20" style={{ width: `${share(row().traded, l().maxTraded)}%` }} />
                            <span class="relative text-[10px] leading-none text-terminal-muted" style={{ 'line-height': `${rowHeight()}px` }}>
                              {row().traded ? fixed(row().traded, volDigits()) : ''}
                            </span>
                          </div>
                        </div>
                      );
                    }}
                  </For>
                )}
              </Show>
            </LadderArea>
          </>
        )}
      </Show>
    </div>
  );
}

/**
 * The rows' box. Its own component, so the wheel listener and the size
 * observer attach when it mounts: the ladder can mount without an instrument
 * and get one later. The wheel listener is not passive, so Ctrl+wheel can be
 * kept from zooming the page.
 */
function LadderArea(props: { busy: boolean; onWheel: (e: WheelEvent) => void; onHeight: (h: number) => void; children: JSX.Element }) {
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
    <div ref={(e) => (el = e)} class={['min-h-0 flex-1 overflow-hidden', { 'cursor-progress': props.busy }]} aria-busy={props.busy ? 'true' : undefined} data-pm-ladder="">
      {props.children}
    </div>
  );
}
