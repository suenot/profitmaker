import { For, Show, createSignal, onCleanup } from 'solid-js';
import { Bot, TriangleAlert } from 'lucide';
import type { MarginLoan } from '@profitmaker/types/contract';
import type { Bus, ProposalView } from '../sync/bus';
import { ApiError } from '../server/http';
import { Icon } from '../ui/Icon';
import { SandboxMark } from '../ui/SandboxMark';
import { MARGIN_LOAN_LABELS, MARGIN_MODE_LABELS } from '../widgets/orderform/model';

const message = (err: unknown) => {
  // No trade grant here (an API token, local mode without exchange keys): say what is missing, not the command name.
  if (err instanceof ApiError && err.code === 'FORBIDDEN') return 'This page cannot trade: placing an order needs a sign-in in the terminal.';
  return err instanceof Error ? err.message : String(err);
};

/**
 * Orders an agent proposed (orders.propose): one card each, on top of the
 * terminal and of a maximized widget, until the owner answers. Confirm places it on the server, exactly
 * once; Reject drops it. Another open page that answers first closes the card
 * here too. A card shows when it expires. While the agent column is open, the
 * cards are in it instead (agent/AgentColumn.tsx).
 */
export function OrderProposals(props: { bus: Bus }) {
  return (
    <div class="pointer-events-none fixed inset-x-0 top-14 z-[10006] flex flex-col items-center gap-2" data-pm-proposals="">
      <ProposalCards bus={props.bus} />
    </div>
  );
}

/** A card per proposal; `fluid` cards take the width they are given. */
export function ProposalCards(props: { bus: Bus; fluid?: boolean }) {
  // By id: the bus replaces a proposal when it settles, and its card still has the answer to show.
  return (
    <For each={props.bus.proposals()} keyed={(p) => p.proposal_id}>
      {(p) => <ProposalCard bus={props.bus} p={p()} fluid={props.fluid} />}
    </For>
  );
}

function ProposalCard(props: { bus: Bus; p: ProposalView; fluid?: boolean }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [done, setDone] = createSignal<string | null>(null);
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(timer));
  const o = () => props.p.order;
  const isMargin = () => o().market === 'margin';
  const proposalLoan = (): MarginLoan => o().loan ?? 'none';
  const borrows = () => isMargin() && proposalLoan() === 'borrow';
  const modeLabel = () => (o().margin_mode ? MARGIN_MODE_LABELS[o().margin_mode!] : MARGIN_MODE_LABELS.cross);
  const left = () => Math.max(0, Math.round(props.p.expires_ts_us / 1000 - now()) / 1000);
  const account = () => props.bus.accounts().find((a) => a.id === o().account_id);
  const close = (after = 0) => setTimeout(() => props.bus.dismissProposal(props.p.proposal_id), after);

  // Settled with a failure (the exchange refused it): the card can only be closed.
  const [failed, setFailed] = createSignal(false);
  // Made anew after the answer (the agent column opened or closed): the order is not offered again.
  const answered = () => props.p.status !== 'pending' && !busy() && !done();

  async function answer(confirm: boolean) {
    setBusy(true);
    setError(null);
    props.bus.holdProposal(props.p.proposal_id, true);
    try {
      const r = confirm
        ? await props.bus.query('orders.confirmProposal', { proposal_id: props.p.proposal_id })
        : await props.bus.query('orders.rejectProposal', { proposal_id: props.p.proposal_id });
      if (r.status === 'failed') {
        setError(r.message ?? 'the exchange refused the order');
        setFailed(true);
      } else if (r.status === 'pending') {
        props.bus.holdProposal(props.p.proposal_id, false);
      } else {
        setDone(r.status === 'placed' ? `Placed${r.order ? `: order ${r.order.id}` : ''}.` : 'Rejected.');
        close(r.status === 'placed' ? 2500 : 0);
      }
    } catch (err) {
      setError(message(err));
      // Nothing settled here (no trade access, a lost connection): another page may still answer it.
      props.bus.holdProposal(props.p.proposal_id, false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      class={`pointer-events-auto rounded-window border bg-terminal-widget p-3 text-xs text-terminal-text ${borrows() ? 'border-amber-500/50' : 'border-terminal-border'} ${props.fluid ? '' : 'w-[420px] shadow-xl'}`}
      data-pm-proposal={props.p.proposal_id}
    >
      <div class="mb-2 flex items-center gap-2">
        <Show
          when={borrows()}
          fallback={<Icon icon={Bot} size={14} class="text-terminal-muted" />}
        >
          <Icon icon={TriangleAlert} size={14} class="text-amber-600 dark:text-amber-400" />
        </Show>
        <span class={borrows() ? 'font-medium text-amber-700 dark:text-amber-400' : 'font-medium'} data-pm-proposal-title="">
          {borrows() ? 'An agent proposes an order that borrows' : 'An agent proposes an order'}
        </span>
        <span class="flex-1" />
        <Show when={props.p.status === 'pending'}>
          <span class="tabular-nums text-terminal-muted" title="The proposal lapses then">
            {Math.floor(left() / 60)}:{String(Math.floor(left() % 60)).padStart(2, '0')}
          </span>
        </Show>
      </div>
      <div class="mb-1 flex flex-wrap items-baseline gap-x-2 text-sm">
        <span class={o().side === 'buy' ? 'font-semibold text-terminal-positive' : 'font-semibold text-terminal-negative'}>{o().side.toUpperCase()}</span>
        <span class="font-mono">{o().amount}</span>
        <span class="font-medium">{o().symbol}</span>
        <span class="text-terminal-muted">
          {o().type === 'limit' ? `limit at ${o().price}` : 'at market'}
          {o().time_in_force ? ` · ${o().time_in_force}` : ''}
          {o().post_only ? ' · post only' : ''}
          {o().reduce_only ? ' · reduce only' : ''}
          {o().leverage !== undefined ? ` · ${o().leverage}x` : ''}
          {o().trigger_price !== undefined ? ` · kept by the exchange until the price ${o().trigger_when === 'above' ? 'rises to' : 'falls to'} ${o().trigger_price}` : ''}
          {o().take_profit ? ` · take profit ${o().take_profit!.trigger_price}` : ''}
          {o().stop_loss ? ` · stop loss ${o().stop_loss!.trigger_price}` : ''}
        </span>
      </div>
      <Show when={isMargin()}>
        <div
          class={`mb-1.5 flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium ${borrows() ? 'border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'bg-terminal-accent/40 text-terminal-text'}`}
          data-pm-proposal-margin=""
        >
          <span>{modeLabel()} margin</span>
          <span>·</span>
          <span>{MARGIN_LOAN_LABELS[proposalLoan()]}</span>
        </div>
      </Show>
      <div class="mb-2 flex items-center gap-1.5 text-terminal-muted">
        <span>{account()?.label || o().account_id} · {o().exchange} · {o().market}</span>
        <Show when={account()?.sandbox}>
          <SandboxMark />
        </Show>
      </div>
      <Show when={props.p.note}>{(n) => <p class="mb-2 rounded bg-terminal-accent/40 p-2 leading-snug">{n()}</p>}</Show>
      <Show when={error()}>{(e) => <p class="mb-2 text-red-500">{e()}</p>}</Show>
      <Show when={answered() && !error()}><p class="mb-2 text-terminal-muted">This proposal is already answered: {props.p.status}.</p></Show>
      <Show when={!failed() && !answered()} fallback={
        <div class="flex justify-end">
          <button type="button" class="rounded-ui border border-terminal-border px-3 py-1.5 hover:bg-terminal-accent/40" onClick={() => close()}>
            Close
          </button>
        </div>
      }>
      <Show
        when={!done()}
        fallback={<p class="text-terminal-positive">{done()}</p>}
      >
        <div class="flex justify-end gap-2">
          <button type="button" class="rounded-ui border border-terminal-border px-3 py-1.5 hover:bg-terminal-accent/40 disabled:opacity-50" disabled={busy()} onClick={() => void answer(false)}>
            Reject
          </button>
          <button
            type="button"
            class={`rounded-ui px-3 py-1.5 hover:opacity-90 disabled:opacity-50 ${borrows() ? 'bg-amber-600 font-medium text-white hover:bg-amber-500' : 'bg-brand text-brand-ink'}`}
            disabled={busy() || left() <= 0}
            onClick={() => void answer(true)}
          >
            {busy() ? 'Placing…' : borrows() ? 'Confirm and borrow' : 'Confirm and place'}
          </button>
        </div>
      </Show>
      </Show>
    </div>
  );
}
