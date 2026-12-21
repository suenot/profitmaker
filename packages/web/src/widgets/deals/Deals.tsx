import { For, Show, createMemo, createSignal } from 'solid-js';
import { ArrowLeft, Download, FileText, LoaderCircle, Plus, Trash2, X } from 'lucide';
import type { MyTrade } from '@profitmaker/types/contract';
import { createAccountReads } from '../../account/reads';
import { fmtQty } from '../../lib/qty';
import { formatClock, formatDay } from '../../lib/time';
import { randomId } from '../../lib/ids';
import type { Deal, DealFill } from '../../state/deals';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { ORDER_SCOPES } from '../tradingdata/data';
import { dealStats, fillOf, formatSpan, importRoundTrips, mainQuote, summary, type DealStats } from './model';

/** Fills read per account and wallet for an import or the picker (the React widget read 200). */
export const DEAL_FILLS_LIMIT = 200;

/**
 * Deals: groups of own fills the user follows as one trade, kept in this
 * browser. Import from accounts reads the latest fills of every account and
 * makes a deal of each round trip of a symbol (the position leaves zero and
 * comes back); a deal still holding goes on with later fills. A deal shows
 * the value bought and sold, the fees and the P&L per quote currency, all
 * computed from its fills.
 */
export default function DealsBody(props: WidgetEnv) {
  const p = props.portfolio;
  const deals = () => props.deals.state.deals;
  const [openId, setOpenId] = createSignal<string | null>(null);
  const open = () => deals().find((d) => d.id === openId());
  const fills = createAccountReads<MyTrade>({
    owner: p.owner,
    accounts: p.accounts,
    scopes: ORDER_SCOPES,
    query: () => 'deals',
    read: async (account, scope) =>
      (await props.bus.query('account.myTrades', { account_id: account.id, exchange: account.exchange, market: scope.market, limit: DEAL_FILLS_LIMIT })).trades,
    idOf: (t) => JSON.stringify([t.market, t.symbol, t.id]),
  });
  const accountFills = createMemo(() => fills.rows().map((r) => fillOf(r.item, r.account.id)));
  const [importing, setImporting] = createSignal(false);
  const [note, setNote] = createSignal<string | null>(null);

  const newDeal = (name: string): Deal => ({ id: randomId('deal-'), name, note: '', created_ts_us: Date.now() * 1000, fills: [] });

  async function importFromAccounts() {
    if (importing() || p.accounts().length === 0) return;
    setImporting(true);
    setNote(null);
    try {
      await fills.refresh(0);
      const { created, extended } = importRoundTrips(deals(), accountFills(), (f) => newDeal(`${f.symbol} ${formatDay(f.ts_us, props.prefs.state.tz)}`));
      for (const d of extended) props.deals.upsert(d);
      props.deals.addMany(created);
      const added = created.reduce((n, d) => n + d.fills.length, 0) + extended.reduce((n, d) => n + d.fills.length, 0) - extended.reduce((n, d) => n + (deals().find((x) => x.id === d.id)?.fills.length ?? 0), 0);
      const failed = fills.failures().filter((f) => !f.cached);
      setNote(
        created.length + extended.length === 0
          ? 'No new fills to import'
          : `${created.length} new deal${created.length === 1 ? '' : 's'}${extended.length ? `, ${extended.length} open deal${extended.length === 1 ? '' : 's'} continued` : ''}${added > 0 ? ` (${added} fills)` : ''}`,
      );
      if (failed.length) setNote((n) => `${n}. Could not read ${failed.map((f) => f.account.label || f.account.exchange).join(', ')}: ${failed[0]!.error}`);
    } finally {
      setImporting(false);
    }
  }

  function addDeal() {
    const d = newDeal('New Deal');
    props.deals.upsert(d);
    setOpenId(d.id);
  }

  return (
    <div class="flex h-full min-h-0 flex-col text-terminal-text" data-pm-deals="" data-pm-differs="deals">
      <Show
        when={open()}
        fallback={
          <DealsList
            deals={deals()}
            tz={props.prefs.state.tz}
            importing={importing()}
            canImport={p.accounts().length > 0}
            note={note()}
            onImport={() => void importFromAccounts()}
            onAdd={addDeal}
            onOpen={setOpenId}
            onDelete={(id) => props.deals.remove(id)}
          />
        }
      >
        {(d) => (
          <DealDetails
            deal={d()}
            tz={props.prefs.state.tz}
            accountFills={accountFills()}
            loadingFills={fills.loading()}
            canPick={p.accounts().length > 0}
            onLoadFills={() => void fills.refresh(60_000)}
            onBack={() => setOpenId(null)}
            onSave={(next) => props.deals.upsert(next)}
          />
        )}
      </Show>
    </div>
  );
}

const money = (n: number, quote: string) => `${n < 0 ? '-' : ''}${fmtQty(Math.abs(n))} ${quote}`;
const pnlClass = (n: number) => (n > 0 ? 'text-terminal-positive' : n < 0 ? 'text-terminal-negative' : '');

function Pnl(props: { stats: DealStats }) {
  return (
    <span class="tabular-nums">
      <For each={props.stats.byQuote}>
        {(q, i) => (
          <span class={pnlClass(q.pnl)}>
            {i() > 0 ? ' · ' : ''}
            {q.pnl > 0 ? '+' : ''}
            {money(q.pnl, q.quote)}
          </span>
        )}
      </For>
    </span>
  );
}

function DealsList(props: {
  deals: readonly Deal[];
  tz: string;
  importing: boolean;
  canImport: boolean;
  note: string | null;
  onImport: () => void;
  onAdd: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const quote = createMemo(() => mainQuote(props.deals));
  const sum = createMemo(() => summary(props.deals, quote()));
  const [confirming, setConfirming] = createSignal<string | null>(null);
  const sorted = createMemo(() =>
    [...props.deals]
      .map((d) => ({ d, s: dealStats(d) }))
      .sort((a, b) => (b.s.lastUs ?? b.d.created_ts_us) - (a.s.lastUs ?? a.d.created_ts_us)),
  );
  return (
    <>
      <div class="mb-3 flex items-center justify-between gap-2">
        <h3 class="text-base font-medium">Deals</h3>
        <div class="flex gap-2">
          <Show when={props.canImport}>
            <button
              type="button"
              class="flex items-center gap-1.5 rounded border border-terminal-border px-2.5 py-1.5 text-xs hover:bg-terminal-accent/40 disabled:opacity-50"
              disabled={props.importing}
              onClick={() => props.onImport()}
              title={`Read the latest ${DEAL_FILLS_LIMIT} fills of each account and wallet and make a deal of each round trip`}
            >
              <Icon icon={props.importing ? LoaderCircle : Download} size={14} class={props.importing ? 'animate-spin' : ''} />
              Import from accounts
            </button>
          </Show>
          <button type="button" class="flex items-center gap-1.5 rounded-ui bg-brand px-2.5 py-1.5 text-xs text-brand-ink hover:opacity-90" onClick={() => props.onAdd()}>
            <Icon icon={Plus} size={14} />
            Add Deal
          </button>
        </div>
      </div>
      <Show when={props.note}>
        <p class="mb-2 text-xs text-terminal-muted" data-pm-deals-note="">
          {props.note}
        </p>
      </Show>
      <Show
        when={props.deals.length > 0}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center text-center">
            <Icon icon={FileText} size={40} class="mb-3 text-terminal-text/60" />
            <h3 class="mb-1 text-lg font-medium">No deals yet</h3>
            <p class="mb-4 text-sm text-terminal-muted">Start tracking your trading deals</p>
            <button type="button" class="rounded-ui bg-brand px-3 py-1.5 text-sm text-brand-ink hover:opacity-90" onClick={() => props.onAdd()}>
              Create First Deal
            </button>
          </div>
        }
      >
        <div class="mb-3 grid grid-cols-4 gap-2 text-xs">
          <Card label="Total Deals">{props.deals.length}</Card>
          <Card label="Win Rate">{sum().closed ? `${sum().winRate.toFixed(0)}%` : '—'}</Card>
          <Card label={`Total Profit, ${quote()}`}>
            <span class="text-terminal-positive">{sum().profit ? `+${fmtQty(sum().profit)}` : '0'}</span>
          </Card>
          <Card label={`Total Loss, ${quote()}`}>
            <span class="text-terminal-negative">{sum().loss ? fmtQty(sum().loss) : '0'}</span>
          </Card>
        </div>
        <div class="min-h-0 flex-1 overflow-auto text-xs">
          <div class="sticky top-0 flex items-center border-b border-terminal-border bg-terminal-widget px-2 py-2 font-medium text-terminal-muted">
            <div class="min-w-0 flex-[1.6]">Name</div>
            <div class="min-w-0 flex-1">Pairs</div>
            <div class="w-12 text-right">Fills</div>
            <div class="min-w-0 flex-[1.2] text-right">P&amp;L</div>
            <div class="min-w-0 flex-1 text-right">Opened</div>
            <div class="w-20 text-right">Time</div>
            <div class="w-16" />
          </div>
          <For each={sorted()}>
            {(row) => (
              <div
                class="flex cursor-pointer items-center border-b border-terminal-border/30 px-2 py-2 hover:bg-terminal-accent/10"
                data-pm-deal={row.d.id}
                onClick={() => props.onOpen(row.d.id)}
              >
                <div class="min-w-0 flex-[1.6]">
                  <div class="truncate font-medium">{row.d.name}</div>
                  <Show when={row.d.note}>
                    <div class="truncate text-[11px] text-terminal-muted">{row.d.note}</div>
                  </Show>
                </div>
                <div class="min-w-0 flex-1 truncate">{row.s.pairs.join(', ') || '—'}</div>
                <div class="w-12 text-right tabular-nums">{row.s.fills}</div>
                <div class="min-w-0 flex-[1.2] truncate text-right">
                  <Show when={row.s.fills > 0} fallback="—">
                    <Pnl stats={row.s} />
                    <Show when={!row.s.closed}>
                      <div class="text-[11px] text-amber-500">open · realized</div>
                    </Show>
                  </Show>
                </div>
                <div class="min-w-0 flex-1 truncate text-right text-terminal-muted">{row.s.openUs ? formatDay(row.s.openUs, props.tz) : '—'}</div>
                <div class="w-20 text-right text-terminal-muted tabular-nums">{row.s.openUs && row.s.lastUs ? formatSpan(row.s.openUs, row.s.lastUs) : '—'}</div>
                <div class="w-16 text-right" onClick={(e) => e.stopPropagation()}>
                  <Show
                    when={confirming() === row.d.id}
                    fallback={
                      <button type="button" class="rounded p-1 text-terminal-muted hover:text-terminal-negative" aria-label={`Delete deal ${row.d.name}`} onClick={() => setConfirming(row.d.id)}>
                        <Icon icon={Trash2} size={14} />
                      </button>
                    }
                  >
                    <button type="button" class="rounded bg-terminal-negative/15 px-1.5 py-0.5 text-terminal-negative" onClick={() => props.onDelete(row.d.id)}>
                      Delete?
                    </button>
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

function Card(props: { label: string; children: import('@solidjs/web').JSX.Element }) {
  return (
    <div class="rounded-md bg-terminal-accent/20 p-2">
      <div class="text-[11px] text-terminal-muted">{props.label}</div>
      <div class="mt-0.5 text-sm font-medium tabular-nums">{props.children}</div>
    </div>
  );
}

function DealDetails(props: {
  deal: Deal;
  tz: string;
  accountFills: readonly DealFill[];
  loadingFills: boolean;
  canPick: boolean;
  onLoadFills: () => void;
  onBack: () => void;
  onSave: (d: Deal) => void;
}) {
  const s = createMemo(() => dealStats(props.deal));
  const [picking, setPicking] = createSignal(false);
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());
  const inDeal = createMemo(() => new Set(props.deal.fills.map((f) => f.key)));
  const candidates = createMemo(() => props.accountFills.filter((f) => !inDeal().has(f.key)).sort((a, b) => b.ts_us - a.ts_us));
  const sortedFills = createMemo(() => [...props.deal.fills].sort((a, b) => a.ts_us - b.ts_us));
  const save = (patch: Partial<Deal>) => props.onSave({ ...props.deal, ...patch });
  const addPicked = () => {
    const keys = picked();
    save({ fills: [...props.deal.fills, ...candidates().filter((f) => keys.has(f.key))].sort((a, b) => a.ts_us - b.ts_us) });
    setPicked(new Set<string>());
    setPicking(false);
  };
  const toggle = (key: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div class="flex h-full min-h-0 flex-col" data-pm-deal-details={props.deal.id}>
      <div class="mb-3 flex items-center gap-2">
        <button type="button" class="rounded p-1 hover:bg-terminal-accent/40" aria-label="Back to deals" onClick={() => props.onBack()}>
          <Icon icon={ArrowLeft} size={16} />
        </button>
        <h3 class="flex-1 text-base font-medium">Deal Details</h3>
        <Show when={props.canPick && !picking()}>
          <button
            type="button"
            class="flex items-center gap-1.5 rounded-ui bg-brand px-2.5 py-1.5 text-xs text-brand-ink hover:opacity-90"
            onClick={() => {
              setPicking(true);
              props.onLoadFills();
            }}
          >
            <Icon icon={Plus} size={14} />
            Add Trades
          </button>
        </Show>
      </div>
      <div class="mb-3 grid grid-cols-2 gap-2 text-xs">
        <label class="space-y-1">
          <span class="text-terminal-muted">Deal Name</span>
          <input
            class="w-full rounded border border-terminal-border bg-terminal-accent/20 px-2 py-1.5 text-sm"
            value={props.deal.name}
            aria-label="Deal name"
            onChange={(e) => save({ name: e.currentTarget.value.trim() || 'Deal' })}
          />
        </label>
        <label class="space-y-1">
          <span class="text-terminal-muted">Note</span>
          <input class="w-full rounded border border-terminal-border bg-terminal-accent/20 px-2 py-1.5 text-sm" value={props.deal.note} aria-label="Note" onChange={(e) => save({ note: e.currentTarget.value })} />
        </label>
      </div>
      <div class="mb-3 grid grid-cols-4 gap-2 text-xs" data-pm-deal-stats="">
        <Card label="Pairs">{s().pairs.join(', ') || '—'}</Card>
        <Card label="Fills">{`${s().fills} (${s().buys} buy, ${s().sells} sell)`}</Card>
        <Card label={s().closed || !s().fills ? 'P&L' : 'Realized P&L'}>{s().fills ? <Pnl stats={s()} /> : '—'}</Card>
        <Card label="Time">{s().openUs && s().lastUs ? formatSpan(s().openUs!, s().lastUs!) : '—'}</Card>
        <For each={s().byQuote}>
          {(q) => (
            <>
              <Card label={`Debited, ${q.quote}`}>{fmtQty(q.debited)}</Card>
              <Card label={`Credited, ${q.quote}`}>{fmtQty(q.credited)}</Card>
              <Card label={`Fees, ${q.quote}`}>{fmtQty(q.fees)}</Card>
            </>
          )}
        </For>
        <Show when={!s().closed && s().fills > 0}>
          <Card label="Still held">
            <span class="text-amber-500">{s().open.map((o) => `${fmtQty(o.amount)} ${o.symbol.split('/')[0]}`).join(', ')}</span>
          </Card>
        </Show>
      </div>
      <Show when={s().otherFees.length > 0}>
        <p class="mb-2 text-xs text-terminal-muted">Fees in other coins, not in the P&amp;L: {s().otherFees.map((f) => `${fmtQty(f.cost)} ${f.currency}`).join(', ')}</p>
      </Show>

      <Show
        when={picking()}
        fallback={
          <Show
            when={sortedFills().length > 0}
            fallback={
              <div class="flex flex-1 flex-col items-center justify-center text-center text-sm text-terminal-muted">
                <p class="font-medium text-terminal-text">No trades in this deal</p>
                <p>Add trades to track deal performance</p>
              </div>
            }
          >
            <FillTable fills={sortedFills()} tz={props.tz} onRemove={(key) => save({ fills: props.deal.fills.filter((f) => f.key !== key) })} />
          </Show>
        }
      >
        <div class="mb-2 flex items-center justify-between text-xs">
          <span class="text-terminal-muted">
            {props.loadingFills ? 'Reading your fills…' : `${candidates().length} fills not in this deal (the latest ${DEAL_FILLS_LIMIT} of each account and wallet)`}
          </span>
          <div class="flex gap-2">
            <button type="button" class="rounded px-2 py-1 hover:bg-terminal-accent/40" onClick={() => setPicking(false)}>
              Cancel
            </button>
            <button type="button" class="rounded-ui bg-brand px-2 py-1 text-brand-ink disabled:opacity-50" disabled={picked().size === 0} onClick={addPicked}>
              Add {picked().size} trade{picked().size === 1 ? '' : 's'}
            </button>
          </div>
        </div>
        <FillTable fills={candidates()} tz={props.tz} picked={picked()} onPick={toggle} />
      </Show>
    </div>
  );
}

function FillTable(props: { fills: readonly DealFill[]; tz: string; picked?: ReadonlySet<string>; onPick?: (key: string) => void; onRemove?: (key: string) => void }) {
  return (
    <div class="min-h-0 flex-1 overflow-auto text-xs">
      <div class="sticky top-0 flex items-center border-b border-terminal-border bg-terminal-widget px-2 py-2 font-medium text-terminal-muted">
        <Show when={props.onPick}>
          <div class="w-6" />
        </Show>
        <div class="min-w-0 flex-[1.4]">Date</div>
        <div class="min-w-0 flex-[1.2]">Pair</div>
        <div class="w-12">Side</div>
        <div class="min-w-0 flex-1 text-right">Price</div>
        <div class="min-w-0 flex-1 text-right">Amount</div>
        <div class="min-w-0 flex-1 text-right">Value</div>
        <div class="min-w-0 flex-1 text-right">Fee</div>
        <Show when={props.onRemove}>
          <div class="w-8" />
        </Show>
      </div>
      <For each={props.fills}>
        {(f) => (
          <div class="flex items-center border-b border-terminal-border/30 px-2 py-1.5 hover:bg-terminal-accent/10" data-pm-deal-fill={f.id}>
            <Show when={props.onPick}>
              <div class="w-6">
                <input type="checkbox" aria-label={`Pick fill ${f.id}`} checked={props.picked?.has(f.key) ?? false} onChange={() => props.onPick?.(f.key)} />
              </div>
            </Show>
            <div class="min-w-0 flex-[1.4] truncate text-terminal-muted">{f.ts_us ? `${formatDay(f.ts_us, props.tz)} ${formatClock(f.ts_us, { tz: props.tz, precision: 's' })}` : '—'}</div>
            <div class="min-w-0 flex-[1.2] truncate">
              {f.symbol}
              <Show when={f.exchange}>
                <span class="ml-1 text-terminal-muted">{f.exchange}</span>
              </Show>
            </div>
            <div class={['w-12 font-medium', f.side === 'buy' ? 'text-terminal-positive' : 'text-terminal-negative']}>{f.side.toUpperCase()}</div>
            <div class="min-w-0 flex-1 text-right tabular-nums">{fmtQty(f.price)}</div>
            <div class="min-w-0 flex-1 text-right tabular-nums">{fmtQty(f.amount)}</div>
            <div class="min-w-0 flex-1 text-right tabular-nums">{fmtQty(f.price * f.amount)}</div>
            <div class="min-w-0 flex-1 text-right tabular-nums text-terminal-muted">{f.fee ? `${fmtQty(f.fee.cost)} ${f.fee.currency}` : '—'}</div>
            <Show when={props.onRemove}>
              <div class="w-8 text-right">
                <button type="button" class="rounded p-0.5 text-terminal-muted hover:text-terminal-negative" aria-label={`Remove fill ${f.id}`} onClick={() => props.onRemove?.(f.key)}>
                  <Icon icon={X} size={12} />
                </button>
              </div>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
