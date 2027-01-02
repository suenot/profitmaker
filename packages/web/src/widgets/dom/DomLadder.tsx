import { For, Show, createMemo, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Crosshair, LocateFixed, Lock, MoveVertical } from 'lucide';
import type { Market, Position } from '@profitmaker/types/contract';
import { createHotkeyHandler } from '../../lib/hotkeyHandler';
import { hotkeyHint, withHotkey } from '../../lib/hotkeys';
import { conditionalLabel, conditionalsOf, priceText } from '../../trading/conditionals';
import { TRADE_BLOCK_NOTICE, tradeTarget, type TradeTarget } from '../../trading/orders';
import { Icon } from '../../ui/Icon';
import { SandboxMark } from '../../ui/SandboxMark';
import { useAccountHandle } from '../account';
import type { WidgetEnv } from '../env';
import { formatGrouped, formatSize, sizeDecimals } from '../format';
import { createLeverageTerms, createOrderLeverage } from '../leverage';
import { shownMarket, useMarketHandle } from '../market';
import { GROUP_MULTIPLIERS, formatStep } from '../orderbook/book';
import { NoMarket, WidgetErrorLine } from '../parts';
import { MAX_ROW_HEIGHT, MIN_ROW_HEIGHT, readDomConfig } from './config';
import { createTradeActions } from './actions';
import { LeverageInput } from './LeverageInput';
import { createPriceGrid } from './grid';
import { PrintWindow, buildLadder, type CondCell, type LadderRow } from './ladder';

type Side = 'buy' | 'sell';

/**
 * DOM Ladder: a fixed price grid with the book,
 * your own orders and recent prints per row, and click-to-trade. A click on a
 * bid cell places a limit buy at that row, an ask cell a limit sell; a click
 * on your own size cancels those orders. Conditional orders the server keeps
 * (take profit, stop loss, trailing stop, stop) show as a tag on the row they
 * fire at, and the same click cancels them. The grid sits on multiples of the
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
  const sandbox = () => props.bus.accounts().some((a) => a.id === target()?.account_id && a.sandbox === true);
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
  // Conditional orders the server keeps for this account and instrument.
  const conds = createMemo(() => conditionalsOf(props.bus.conditionals(), target()));
  const position = createMemo((): Position | null => {
    const t = target();
    return t ? ((positionsH()?.positions()?.positions ?? []).find((p) => p.symbol === t.symbol && p.contracts > 0) ?? null) : null;
  });

  // ---- grid ------------------------------------------------------------------

  const instKey = () => {
    const i = props.instrument();
    return i ? [i.exchange, i.market, i.symbol].join('|') : '';
  };
  const grid = createPriceGrid({
    instKey,
    book,
    saved: () => cfg(),
    save: (patch) => props.setConfig(patch),
    rowHeights: { min: MIN_ROW_HEIGHT, max: MAX_ROW_HEIGHT },
  });
  const { tick, autoStep, ownMultiplier, step, decimals, rowHeight, follow, mid, center, toggleFollow, snap } = grid;
  const price = (p: number) => p.toFixed(decimals());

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
    return buildLadder({ bids: b.bids, asks: b.asks, orders: myOrders(), conditionals: conds(), trades: recent(), step: s, center: c, count: rowCount() });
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
  const bookDigits = createMemo(() => digits((r) => [r.bid, r.ask, r.myBid, r.myAsk, r.condBuy?.size ?? 0, r.condSell?.size ?? 0]));
  const volDigits = createMemo(() => digits((r) => [r.traded]));
  const fixed = (v: number, d: number) => (v > 0 && v < 1e-8 ? v.toExponential(1) : formatGrouped(v, d, d));
  const size = (v: number) => fixed(v, bookDigits());

  // ---- trading -----------------------------------------------------------------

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

  // ---- view ----------------------------------------------------------------------

  const working = () => myOrders().length;
  const accountError = () => ordersH()?.error() ?? positionsH()?.error() ?? null;
  const market = (): Market | null => props.instrument()?.market ?? null;
  const cellTitle = (side: Side, row: LadderRow) => {
    const b = blocked();
    return b ? TRADE_BLOCK_NOTICE[b].title : `Limit ${side} at ${price(row.price)}`;
  };
  const tradeButton = 'rounded px-2 py-0.5';
  // What a click on an own-orders cell cancels: your orders there and the server's conditional orders.
  const ownTitle = (side: Side, row: LadderRow) => {
    const mine = side === 'buy' ? row.myBid : row.myAsk;
    const c = side === 'buy' ? row.condBuy : row.condSell;
    const parts = [
      ...(mine ? [`your ${side} orders at ${price(row.price)}`] : []),
      ...(c?.orders ?? []).map((o) => `${conditionalLabel(o, priceText, formatSize)} (kept by the server)`),
    ];
    return parts.length ? `Click to cancel:\n${parts.join('\n')}` : undefined;
  };
  const cancelOwn = (side: Side, row: LadderRow) => {
    const c = side === 'buy' ? row.condBuy : row.condSell;
    return cancelRow(side === 'buy' ? row.myBidIds : row.myAskIds, (c?.orders ?? []).map((o) => o.id));
  };

  const drawnMarket = () => shownMarket(props, bookH()?.error());
  return (
    <div
      ref={(el) => (root = el)}
      class="flex h-full w-full flex-col text-xs outline-none"
      tabindex={0}
      onKeyDown={(e) => onKey(e)}
      onMouseDown={keepFocus}
      data-pm-dom=""
    >
      <Show when={drawnMarket() && bookH()?.error()}>{(err) => <WidgetErrorLine message={err().message} />}</Show>
      <Show when={drawnMarket()} fallback={<NoMarket instrument={props.instrument()} signIn="Sign in to view the order book" />}>
        {(inst) => (
          <>
            <div class="mb-1 flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-nowrap">
              <span class="font-medium text-terminal-text">{inst().symbol}</span>
              <Show when={sandbox()}>
                <SandboxMark />
              </Show>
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
                      grid.chooseMultiplier(v === 'auto' ? null : Number(v));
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
              {/* In a narrow window these go to a second line together, so none of them is cut off. */}
              <div class="ml-auto flex items-center gap-1.5">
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
                <LeverageInput leverage={leverage} />
                <button
                  type="button"
                  tabindex={-1}
                  class={[tradeButton, 'bg-[var(--price-up)] text-[var(--price-up-ink,#fff)] hover:opacity-90', { 'opacity-40': !!blocked() }]}
                  aria-disabled={blocked() ? 'true' : undefined}
                  title={blocked() ? TRADE_BLOCK_NOTICE[blocked()!].title : withHotkey('Buy at market', props.hotkeys.state.bindings.buyMarket)}
                  onClick={() => void place('buy', 'market')}
                >
                  Buy
                </button>
                <button
                  type="button"
                  tabindex={-1}
                  class={[tradeButton, 'bg-[var(--price-down)] text-[var(--price-down-ink,#fff)] hover:opacity-90', { 'opacity-40': !!blocked() }]}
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
            </div>

            <div class="mb-1 flex shrink-0 items-center gap-3 whitespace-nowrap text-[10px] text-terminal-muted" data-pm-dom-status="">
              <span>
                {inst().exchange} · {inst().market}
              </span>
              <Show when={market() !== 'spot'}>
                <Show when={position()} fallback={<span>flat</span>}>
                  {(p) => (
                    <span>
                      <span data-pm-position-side="" style={{ color: p().side === 'long' ? 'var(--price-up)' : 'var(--price-down)' }}>
                        {p().side} {formatSize(p().contracts)}
                        {p().entry_price !== null ? ` @ ${price(p().entry_price!)}` : ''}
                      </span>
                      {p().unrealized_pnl !== null ? (
                        <>
                          {' · PnL '}
                          <span
                            data-pm-position-pnl=""
                            style={{ color: p().unrealized_pnl! > 0 ? 'var(--price-up)' : p().unrealized_pnl! < 0 ? 'var(--price-down)' : undefined }}
                          >
                            {p().unrealized_pnl! >= 0 ? '+' : ''}
                            {p().unrealized_pnl!.toFixed(2)}
                          </span>
                        </>
                      ) : null}
                    </span>
                  )}
                </Show>
              </Show>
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

            <LadderArea busy={busy()} onWheel={grid.onWheel} onHeight={setHeight}>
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
                          <OwnCell side="buy" size={row().myBid} cond={row().condBuy} text={size} title={ownTitle('buy', row())} onCancel={() => void cancelOwn('buy', row())} />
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
                          <OwnCell side="sell" size={row().myAsk} cond={row().condSell} text={size} title={ownTitle('sell', row())} onCancel={() => void cancelOwn('sell', row())} />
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
 * An own-orders cell: your size on the row (amber) and the server's
 * conditional orders there (a sky tag: TP, SL, TS, STP). A click cancels both.
 */
function OwnCell(props: { side: Side; size: number; cond: CondCell | undefined; text: (v: number) => string; title: string | undefined; onCancel: () => void }) {
  return (
    <button
      type="button"
      tabindex={-1}
      class={['flex h-full w-12 items-center gap-0.5 overflow-hidden whitespace-nowrap text-[10px] disabled:cursor-default', props.side === 'buy' ? 'justify-end' : 'justify-start']}
      disabled={!props.size && !props.cond}
      title={props.title}
      data-pm-cell={props.side === 'buy' ? 'my-bid' : 'my-ask'}
      onClick={() => props.onCancel()}
    >
      <Show when={props.size}>
        <span class="text-amber-400">{props.text(props.size)}</span>
      </Show>
      <Show when={props.cond}>
        {(c) => (
          <span class="rounded-sm bg-sky-400/15 px-0.5 font-medium text-sky-400" data-pm-conditional-tag={c().tag}>
            {props.size ? c().tag : `${c().tag} ${props.text(c().size)}`}
          </span>
        )}
      </Show>
    </button>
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
