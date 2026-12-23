import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { ChartColumn, CircleAlert, CircleCheck, CircleX, Clock, Eye, LoaderCircle, RefreshCw, ShoppingCart, TrendingDown, TrendingUp, User, X, type IconNode } from 'lucide';
import type { ConditionalOrder, ExchangeAccount, MyTrade, Order, Position } from '@profitmaker/types/contract';
import type { AccountReads, AccountRow } from '../../account/reads';
import { fmtQty } from '../../lib/qty';
import { formatClock, formatDay } from '../../lib/time';
import { KIND_LABEL, cancelConditionals, priceText, signInNeed } from '../../trading/conditionals';
import { stepsText } from '../../trading/steps';
import { cancelOrder } from '../../trading/orders';
import { Segmented } from '../../ui/controls';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { NoAccounts } from '../NoAccounts';
import { TABS, readTradingDataConfig, type TradingTab } from './config';
import { ORDERS_LIMIT, canTrade, createTradingData } from './data';

/** Reads older than this are made again when a tab shows. */
const SHOW_MAX_AGE_MS = 30_000;

const NOUN: Record<TradingTab, string> = { trades: 'trades', positions: 'positions', orders: 'orders' };
const EMPTY_ICON: Record<TradingTab, IconNode> = { trades: TrendingUp, positions: ChartColumn, orders: ShoppingCart };

/**
 * User Trading Data: the fills, open positions and orders of every exchange
 * account of the user (or of one, in the settings), on three tabs. Each tab
 * reads when it shows and on the refresh button; an open order of an account
 * that may trade can be canceled from its row. The Orders tab also lists the
 * conditional orders the server keeps for those accounts (take profit, stop
 * loss, trailing stop, stop), live, each with its cancel.
 */
export default function TradingDataBody(props: WidgetEnv) {
  const p = props.portfolio;
  const cfg = createMemo(() => readTradingDataConfig(props.widget().config));
  const accounts = createMemo(() => {
    const all = p.accounts();
    const id = cfg().accountId;
    if (id === 'all') return all;
    const one = all.filter((a) => a.id === id);
    return one.length > 0 ? one : all;
  });
  const data = createTradingData({
    bus: props.bus,
    owner: p.owner,
    accounts,
    showClosedOrders: () => cfg().showClosedOrders,
    tradesLimit: () => cfg().tradesLimit,
  });
  const tab = () => cfg().activeTab;
  const reads = (): AccountReads<unknown> => data[tab()] as AccountReads<unknown>;
  createEffect(
    () => [tab(), accounts().map((a) => a.id).join(','), cfg().showClosedOrders, cfg().tradesLimit] as const,
    ([, ids]) => {
      if (ids) void reads().refresh(SHOW_MAX_AGE_MS);
    },
  );
  const tz = () => props.prefs.state.tz;
  const [cancelError, setCancelError] = createSignal<string | null>(null);
  const notes = createMemo(() => {
    const r = reads();
    const out = r.failures().map((f) =>
      f.cached
        ? `Refresh failed for ${f.account.label || f.account.exchange} (${f.wallet}): ${f.error}. Showing the last ${NOUN[tab()]}.`
        : `Could not read ${f.account.label || f.account.exchange}${f.wallet === 'spot' ? '' : ` (${f.wallet})`}: ${f.error}`,
    );
    if (tab() === 'trades' && r.full(cfg().tradesLimit)) out.push(`The latest ${cfg().tradesLimit} fills of each wallet are shown`);
    if (tab() === 'orders' && cfg().showClosedOrders && r.full(ORDERS_LIMIT)) out.push(`The latest ${ORDERS_LIMIT} orders of each wallet are shown`);
    const c = cancelError();
    if (c && tab() === 'orders') out.push(c);
    return out;
  });

  const orders = createMemo(() => [...data.orders.rows()].sort((a, b) => b.item.ts_us - a.item.ts_us));
  const positions = createMemo(() => [...data.positions.rows()].sort((a, b) => Math.abs(b.item.notional ?? 0) - Math.abs(a.item.notional ?? 0)));
  const trades = createMemo(() => [...data.trades.rows()].sort((a, b) => b.item.ts_us - a.item.ts_us));
  // Conditional orders the server keeps for the shown accounts, newest first.
  const conds = createMemo(() => {
    const byId = new Map(accounts().map((a) => [a.id, a]));
    return props.bus
      .conditionals()
      .flatMap((o) => {
        const account = byId.get(o.account_id);
        return account ? [{ account, item: o }] : [];
      })
      .sort((a, b) => b.item.created_ts_us - a.item.created_ts_us);
  });
  const count = () => (tab() === 'orders' ? orders().length + conds().length : tab() === 'positions' ? positions().length : trades().length);

  const [canceling, setCanceling] = createSignal<ReadonlySet<string>>(new Set());
  async function cancel(row: AccountRow<Order>) {
    const o = row.item;
    if (canceling().has(row.key)) return;
    setCanceling((s) => new Set(s).add(row.key));
    setCancelError(null);
    try {
      await cancelOrder({ bus: props.bus, data: props.data }, { account_id: row.account.id, exchange: row.account.exchange, market: o.market, symbol: o.symbol, order_id: o.id });
    } catch (err) {
      setCancelError(`Could not cancel ${o.side} ${fmtQty(o.amount)} ${o.symbol}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCanceling((s) => {
        const next = new Set(s);
        next.delete(row.key);
        return next;
      });
      await data.orders.refreshAccount(row.account.id);
    }
  }

  async function cancelConditional(row: CondRowData) {
    const o = row.item;
    const key = `cond:${o.id}`;
    if (canceling().has(key)) return;
    setCanceling((s) => new Set(s).add(key));
    setCancelError(null);
    const r = await cancelConditionals(props.bus, [o.id]);
    if (r.failed.length) setCancelError(`Could not cancel the ${KIND_LABEL[o.kind].toLowerCase()} ${o.side} ${fmtQty(o.amount)} ${o.symbol}: ${r.failed[0]}`);
    setCanceling((s) => {
      const next = new Set(s);
      next.delete(key);
      return next;
    });
  }

  return (
    <Show
      when={p.signedIn()}
      fallback={<EmptyState icon={User} title="Not signed in" text="Sign in to view trading data" />}
    >
      <Show
        when={p.accounts().length > 0}
        fallback={<NoAccounts system={props.system} icon={ChartColumn} text="Add an exchange account to view trading data" />}
      >
        <div class="flex h-full min-h-0 flex-col text-terminal-text" data-pm-trading-data="">
          <div class="mb-2 flex items-center gap-2">
            <div class="flex-1">
              <Segmented label="Trading data" value={tab()} options={TABS} onChange={(id) => props.setConfig({ activeTab: id })} />
            </div>
            <button
              type="button"
              title={`Refresh ${NOUN[tab()]}`}
              aria-label={`Refresh ${NOUN[tab()]}`}
              class="rounded p-2 hover:bg-terminal-accent/50 disabled:opacity-50"
              disabled={reads().loading()}
              onClick={() => void reads().refresh(0)}
            >
              <Icon icon={RefreshCw} size={14} class={`text-terminal-muted ${reads().loading() ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <Show when={!reads().failed() || count() > 0}>
            <For each={notes()}>{(n) => <p class="mb-1 text-xs text-amber-500">{n}</p>}</For>
          </Show>

          <div class="min-h-0 flex-1 overflow-auto">
            <Show
              when={count() > 0}
              fallback={
                <div class="flex h-full flex-col items-center justify-center text-center text-sm text-terminal-muted">
                  <Show
                    when={!reads().failed()}
                    fallback={
                      <>
                        <Icon icon={CircleX} size={32} class="mb-2 text-red-500" />
                        <p class="mb-2 text-red-500">Error: {reads().failures()[0]?.error}</p>
                        <button type="button" class="rounded bg-terminal-accent/20 px-3 py-1 text-xs hover:bg-terminal-accent/30" onClick={() => void reads().refresh(0)}>
                          Retry
                        </button>
                      </>
                    }
                  >
                    <Show
                      when={!reads().loading()}
                      fallback={
                        <>
                          <Icon icon={LoaderCircle} size={24} class="mb-2 animate-spin" />
                          Loading {NOUN[tab()]}...
                        </>
                      }
                    >
                      <Icon icon={EMPTY_ICON[tab()]} size={32} class="mb-2 text-terminal-text/60" />
                      No {NOUN[tab()]} found
                    </Show>
                  </Show>
                </div>
              }
            >
              <Show when={tab() === 'trades'}>
                <Table head={['Time / Account', 'Symbol / Side', 'Amount', 'Price', 'Total', 'Fee']}>
                  <For each={trades()}>{(r) => <TradeRow row={r} tz={tz()} />}</For>
                </Table>
              </Show>
              <Show when={tab() === 'positions'}>
                <Table head={['Symbol / Account', 'Side', 'Size', 'Entry', 'Mark', 'Notional', 'PnL']}>
                  <For each={positions()}>{(r) => <PositionRow row={r} />}</For>
                </Table>
              </Show>
              <Show when={tab() === 'orders'}>
                <Table head={['Time / Account', 'Symbol', 'Side', 'Amount', 'Price', 'Filled', 'Status', '']}>
                  <For each={conds()}>
                    {(r) => <CondRow row={r} tz={tz()} busy={canceling().has(`cond:${r.item.id}`)} onCancel={() => void cancelConditional(r)} />}
                  </For>
                  <For each={orders()}>{(r) => <OrderRow row={r} tz={tz()} busy={canceling().has(r.key)} onCancel={() => void cancel(r)} />}</For>
                </Table>
              </Show>
            </Show>
          </div>
        </div>
      </Show>
    </Show>
  );
}

const when = (tsUs: number, tz: string) => `${formatDay(tsUs, tz)} ${formatClock(tsUs, { tz, precision: 's' })}`;
const where = (r: AccountRow<unknown>) => `${r.account.exchange}${r.account.label ? ` • ${r.account.label}` : ''} • ${r.wallet}`;
const sideClass = (buy: boolean) => (buy ? 'bg-terminal-positive/15 text-terminal-positive' : 'bg-terminal-negative/15 text-terminal-negative');

function Table(props: { head: string[]; children: JSX.Element }) {
  return (
    <div class="min-w-[560px] text-xs">
      <div class="sticky top-0 flex items-center border-b border-terminal-border bg-terminal-widget px-2 py-2 font-medium text-terminal-muted">
        <For each={props.head}>{(h, i) => <div class={cellClass(i(), props.head.length)}>{h}</div>}</For>
      </div>
      {props.children}
    </div>
  );
}

/** First column left, last right-aligned numbers; an empty last header is the action column. */
function cellClass(i: number, n: number): string {
  if (i === 0) return 'min-w-0 flex-[1.4]';
  if (n === 8 && i === n - 1) return 'w-16 text-right';
  return 'min-w-0 flex-1 text-right';
}

function Cell(props: { i: number; n: number; children: JSX.Element; sub?: string; title?: string | undefined }) {
  return (
    <div class={cellClass(props.i, props.n)} title={props.title}>
      <div class="truncate tabular-nums">{props.children}</div>
      <Show when={props.sub}>
        <div class="truncate text-[11px] text-terminal-muted">{props.sub}</div>
      </Show>
    </div>
  );
}

function TradeRow(props: { row: AccountRow<MyTrade>; tz: string }) {
  const t = () => props.row.item;
  const cost = () => t().cost ?? t().price * t().amount;
  return (
    <div class="flex items-center border-b border-terminal-border/30 px-2 py-2 hover:bg-terminal-accent/10" data-pm-trade-row={t().id}>
      <Cell i={0} n={6} sub={where(props.row)}>
        {when(t().ts_us, props.tz)}
      </Cell>
      <Cell i={1} n={6} sub={t().side.toUpperCase()}>
        {t().symbol}
      </Cell>
      <Cell i={2} n={6}>{fmtQty(t().amount)}</Cell>
      <Cell i={3} n={6}>{fmtQty(t().price)}</Cell>
      <Cell i={4} n={6}>{fmtQty(cost())}</Cell>
      <Cell i={5} n={6}>{t().fee ? `${fmtQty(t().fee!.cost)} ${t().fee!.currency}` : '—'}</Cell>
    </div>
  );
}

function PositionRow(props: { row: AccountRow<Position> }) {
  const p = () => props.row.item;
  const pnl = () => p().unrealized_pnl;
  return (
    <div class="flex items-center border-b border-terminal-border/30 px-2 py-2 hover:bg-terminal-accent/10" data-pm-position-row={p().symbol}>
      <Cell i={0} n={7} sub={where(props.row)}>
        {p().symbol}
      </Cell>
      <div class="flex min-w-0 flex-1 justify-end">
        <span class={['inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium', sideClass(p().side === 'long')]}>
          <Icon icon={p().side === 'long' ? TrendingUp : TrendingDown} size={12} />
          {p().side.toUpperCase()}
        </span>
      </div>
      <Cell i={2} n={7} sub={p().leverage ? `${fmtQty(p().leverage!)}×` : undefined}>
        {fmtQty(p().contracts * (p().contract_size ?? 1))}
      </Cell>
      <Cell i={3} n={7}>{p().entry_price === null ? '—' : fmtQty(p().entry_price!)}</Cell>
      <Cell i={4} n={7}>{p().mark_price === null ? '—' : fmtQty(p().mark_price!)}</Cell>
      <Cell i={5} n={7}>{p().notional === null ? '—' : fmtQty(Math.abs(p().notional!))}</Cell>
      <div class={['min-w-0 flex-1 text-right font-medium tabular-nums', (pnl() ?? 0) > 0 ? 'text-terminal-positive' : (pnl() ?? 0) < 0 ? 'text-terminal-negative' : '']}>
        {pnl() === null ? '—' : `${pnl()! > 0 ? '+' : ''}${fmtQty(pnl()!)}`}
      </div>
    </div>
  );
}

const STATUS: Record<Order['status'], { icon: IconNode; color: string }> = {
  open: { icon: Clock, color: 'text-blue-400' },
  closed: { icon: CircleCheck, color: 'text-green-400' },
  canceled: { icon: CircleX, color: 'text-red-400' },
  expired: { icon: CircleAlert, color: 'text-orange-400' },
  rejected: { icon: CircleX, color: 'text-red-400' },
};

function OrderRow(props: { row: AccountRow<Order>; tz: string; busy: boolean; onCancel: () => void }) {
  const o = () => props.row.item;
  const st = () => STATUS[o().status];
  const pct = () => (o().amount > 0 ? (o().filled / o().amount) * 100 : 0);
  return (
    <div class="flex items-center border-b border-terminal-border/30 px-2 py-2 hover:bg-terminal-accent/10" data-pm-order-row={o().id}>
      <Cell i={0} n={8} sub={where(props.row)}>
        {when(o().ts_us, props.tz)}
      </Cell>
      <Cell i={1} n={8} sub={o().type.toUpperCase()}>
        {o().symbol}
      </Cell>
      <div class="flex min-w-0 flex-1 justify-end">
        <span class={['rounded px-2 py-0.5 font-medium', sideClass(o().side === 'buy')]}>{o().side.toUpperCase()}</span>
      </div>
      <Cell i={3} n={8}>{fmtQty(o().amount)}</Cell>
      <Cell i={4} n={8} sub={o().trigger_price != null ? `trigger ${exactPrice(o().trigger_price!)}` : undefined}>
        {o().price === null ? 'Market' : fmtQty(o().price!)}
      </Cell>
      <Cell i={5} n={8} sub={`${pct().toFixed(1)}%`}>
        {fmtQty(o().filled)}
      </Cell>
      <div class={['flex min-w-0 flex-1 items-center justify-end gap-1 font-medium', st().color]}>
        <Icon icon={st().icon} size={12} />
        {o().status.toUpperCase()}
      </div>
      <div class="w-16 text-right">
        <Show when={o().status === 'open' && canTrade(props.row.account)}>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-terminal-muted hover:bg-terminal-negative/15 hover:text-terminal-negative disabled:opacity-50"
            title={`Cancel ${o().side} ${fmtQty(o().amount)} ${o().symbol}`}
            aria-label={`Cancel order ${o().id}`}
            disabled={props.busy}
            onClick={() => props.onCancel()}
          >
            <Icon icon={props.busy ? LoaderCircle : X} size={12} class={props.busy ? 'animate-spin' : ''} />
            Cancel
          </button>
        </Show>
      </div>
    </div>
  );
}

interface CondRowData {
  account: ExchangeAccount;
  item: ConditionalOrder;
}

const exactPrice = (p: number) => priceText(p, true);

/** Where an order fires: "≤ 97", or for a trailing stop its trail. */
const condPrice = (o: ConditionalOrder) =>
  o.kind === 'trailing_stop'
    ? `${o.trail_percent !== null ? `${o.trail_percent}%` : exactPrice(o.trail_amount ?? 0)} trail`
    : o.trigger_price === null
      ? '—'
      : `${o.when === 'above' ? '≥' : '≤'} ${exactPrice(o.trigger_price)}`;

/** Under the level: the best price a trailing stop follows, and that the distance changes with time. */
const condSub = (o: ConditionalOrder) =>
  [o.kind === 'trailing_stop' && o.peak_price !== null && `best ${exactPrice(o.peak_price)}`, o.steps && 'by time'].filter(Boolean).join(' • ') || undefined;

/** A conditional order the server keeps: the exchange sees it only when it fires. */
function CondRow(props: { row: CondRowData; tz: string; busy: boolean; onCancel: () => void }) {
  const o = () => props.row.item;
  const a = () => props.row.account;
  return (
    <div class="flex items-center border-b border-terminal-border/30 px-2 py-2 hover:bg-terminal-accent/10" data-pm-conditional-row={o().id}>
      <Cell i={0} n={8} sub={`${a().exchange}${a().label ? ` • ${a().label}` : ''} • ${o().market}`}>
        {when(o().created_ts_us, props.tz)}
      </Cell>
      <Cell i={1} n={8} sub={`${KIND_LABEL[o().kind].toUpperCase()}${o().order_type === 'limit' ? ' · LIMIT' : ''}`}>
        {o().symbol}
      </Cell>
      <div class="flex min-w-0 flex-1 justify-end">
        <span class={['rounded px-2 py-0.5 font-medium', sideClass(o().side === 'buy')]}>{o().side.toUpperCase()}</span>
      </div>
      <Cell i={3} n={8}>{fmtQty(o().amount)}</Cell>
      <Cell i={4} n={8} sub={condSub(o())} title={o().steps ? `Distance by time: ${stepsText(o().steps!)}` : undefined}>
        {condPrice(o())}
      </Cell>
      <Cell i={5} n={8}>—</Cell>
      <div class="flex min-w-0 flex-1 items-center justify-end gap-1 font-medium text-sky-400" title={['Kept by the server: the exchange sees the order only when it fires', signInNeed(o(), props.tz)].filter(Boolean).join('. ')}>
        <Icon icon={Eye} size={12} />
        WATCHING
      </div>
      <div class="w-16 text-right">
        <Show when={canTrade(a())}>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-terminal-muted hover:bg-terminal-negative/15 hover:text-terminal-negative disabled:opacity-50"
            title="Stop watching; nothing is sent to the exchange"
            aria-label={`Cancel conditional order ${o().id}`}
            disabled={props.busy}
            onClick={() => props.onCancel()}
          >
            <Icon icon={props.busy ? LoaderCircle : X} size={12} class={props.busy ? 'animate-spin' : ''} />
            Cancel
          </button>
        </Show>
      </div>
    </div>
  );
}
