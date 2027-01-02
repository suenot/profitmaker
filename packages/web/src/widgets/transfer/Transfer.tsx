import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { ArrowDownUp, ArrowRightLeft, LoaderCircle, User } from 'lucide';
import type { ExchangeAccount, TransferBalances, TransferResult, TransferWallets } from '@profitmaker/types/contract';
import { fmtQty, plainDecimal } from '../../lib/qty';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { NoAccounts } from '../NoAccounts';
import { canTrade } from '../tradingdata/data';
import { amountProblem, assetOptions, defaultPair, parseAmount, pickWallet } from './model';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Transfer: moves funds between two wallets of one exchange account (spot to
 * futures, say) through `account.transfer` (contract 1.6.0), after a
 * confirmation. The wallets and their free amounts come from the exchange.
 */
export default function TransferBody(props: WidgetEnv) {
  const p = props.portfolio;
  const accountId = createMemo(() => {
    const saved = props.widget().config?.accountId;
    const list = p.accounts();
    return (typeof saved === 'string' && list.some((a) => a.id === saved) ? saved : list.find(canTrade)?.id ?? list[0]?.id) ?? '';
  });
  const account = () => p.accounts().find((a) => a.id === accountId());
  const [wallets, setWallets] = createSignal<TransferWallets | null>(null);
  const [walletsError, setWalletsError] = createSignal<string | null>(null);
  const [pair, setPair] = createSignal({ from: '', to: '' });
  const [symbolText, setSymbolText] = createSignal('');
  const [balances, setBalances] = createSignal<{ from: TransferBalances | null; to: TransferBalances | null }>({ from: null, to: null });
  const [balancesError, setBalancesError] = createSignal<string | null>(null);
  const [loadingBalances, setLoadingBalances] = createSignal(false);
  const [reload, setReload] = createSignal(0);
  const [currency, setCurrency] = createSignal('');
  const [amountText, setAmountText] = createSignal('');
  const [confirming, setConfirming] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [result, setResult] = createSignal<TransferResult['transfer'] | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  /** Bumped when the account changes: a late answer of the account before is dropped. */
  let gen = 0;
  // The wallets of the account; a new account starts again.
  createEffect(
    () => account(),
    (a) => {
      gen += 1;
      setWallets(null);
      setWalletsError(null);
      setResult(null);
      setError(null);
      if (!a) return;
      let live = true;
      void props.bus.query('account.transferWallets', { account_id: a.id, exchange: a.exchange }).then(
        (w) => {
          if (!live) return;
          setWallets(w);
          setPair(defaultPair(w.wallets));
        },
        (err: unknown) => live && setWalletsError(message(err)),
      );
      return () => {
        live = false;
      };
    },
  );
  const isPerPairWallet = (id: string) =>
    id === 'isolated' || wallets()?.wallets.some((w) => w.id === id && w.needs_symbol === true) === true;
  const needsSymbol = createMemo(() => isPerPairWallet(pair().from) || isPerPairWallet(pair().to));
  const normalizedSymbol = createMemo(() => {
    const s = symbolText().trim().toUpperCase();
    return /^[A-Z0-9._-]+\/[A-Z0-9._-]+$/.test(s) ? s : '';
  });

  // The free amounts of both wallets; again after a transfer.
  createEffect(
    () => [account(), pair().from, pair().to, isPerPairWallet(pair().from), isPerPairWallet(pair().to), normalizedSymbol(), reload()] as const,
    ([a, from, to, fromIso, toIso, sym]) => {
      setBalances({ from: null, to: null });
      setBalancesError(null);
      if (!a || !from || !to) return;
      if ((fromIso || toIso) && !sym) return;
      let live = true;
      setLoadingBalances(true);
      const read = (wallet: string, iso: boolean) =>
        props.bus.query('account.transferBalances', {
          account_id: a.id,
          exchange: a.exchange,
          wallet,
          ...(iso && sym ? { symbol: sym } : {}),
        });
      void Promise.all([read(from, fromIso), read(to, toIso)])
        .then(
          ([f, t]) => live && setBalances({ from: f, to: t }),
          (err: unknown) => live && setBalancesError(message(err)),
        )
        .finally(() => live && setLoadingBalances(false));
      return () => {
        live = false;
      };
    },
  );
  const assets = createMemo(() => assetOptions(balances().from?.balances));
  // Keep the asset while the source holds it, else the first one.
  createEffect(
    () => assets().map((a) => a.currency).join(','),
    () => {
      if (!assets().some((a) => a.currency === currency())) setCurrency(assets()[0]?.currency ?? '');
    },
  );
  const available = () => assets().find((a) => a.currency === currency())?.free ?? 0;
  const amount = () => parseAmount(amountText());
  const problem = () =>
    needsSymbol() && !normalizedSymbol()
      ? 'Enter a trading pair (e.g. BTC/USDT)'
      : currency()
        ? amountProblem(amount(), available())
        : 'No asset to move';
  const labelOf = (id: string) => wallets()?.wallets.find((w) => w.id === id)?.label ?? id;
  const walletText = (id: string, sym?: string) => {
    const base = labelOf(id);
    const s = sym ?? normalizedSymbol();
    return isPerPairWallet(id) && s ? `${base} (${s})` : base;
  };
  const holding = (side: 'from' | 'to') => balances()[side]?.balances.find((b) => b.currency === currency())?.free ?? 0;
  const writable = () => !!account() && canTrade(account()!);
  /** The transfer can go as the form stands: checked again on Confirm, the form may have changed. */
  const ready = () => writable() && problem() === null && !!pair().from && !!pair().to && pair().from !== pair().to;
  // A changed form withdraws the confirmation.
  createEffect(
    () => [amountText(), currency(), pair().from, pair().to, symbolText(), accountId()] as const,
    () => {
      setConfirming(false);
    },
  );

  async function send() {
    const a = account();
    const n = amount();
    if (!a || n === null || sending() || !ready()) return;
    const mine = gen;
    const sym = needsSymbol() ? normalizedSymbol() : '';
    const req = { currency: currency(), amount: n, from: pair().from, to: pair().to, ...(sym ? { symbol: sym } : {}) };
    setSending(true);
    setError(null);
    try {
      const r = await props.bus.query('account.transfer', { account_id: a.id, exchange: a.exchange, ...req });
      if (mine !== gen) return;
      setResult(r.transfer);
      setAmountText('');
    } catch (err) {
      if (mine === gen) setError(message(err));
    } finally {
      setSending(false);
      setConfirming(false);
      if (mine === gen) setReload((x) => x + 1);
      // Every total shows the move: the portfolio reads again after the transfer.
      void p.refresh(0);
    }
  }

  return (
    <Show when={p.signedIn()} fallback={<EmptyState icon={User} title="Not signed in" text="Sign in to move funds" />}>
      <Show
        when={p.accounts().length > 0}
        fallback={<NoAccounts system={props.system} text="Add an exchange account to move funds between its wallets" />}
      >
        <div class="flex h-full min-h-0 flex-col gap-3 text-sm text-terminal-text" data-pm-transfer="">
          <AccountSelect accounts={p.accounts()} value={accountId()} onChange={(id) => props.setConfig({ accountId: id })} />
          <Show when={account() && !canTrade(account()!)}>
            <p class="text-xs text-amber-500">This account can only read: moving funds needs trade access.</p>
          </Show>
          <Show
            when={wallets()}
            fallback={
              <div class="flex flex-1 items-center justify-center text-terminal-muted">
                <Show when={walletsError()} fallback={<><Icon icon={LoaderCircle} size={16} class="mr-2 animate-spin" />Loading wallets</>}>
                  <span class="text-red-500">{walletsError()}</span>
                </Show>
              </div>
            }
          >
            {(w) => (
              <Show when={w().supported && w().wallets.length >= 2} fallback={<p class="text-terminal-muted">Transfers not available on this exchange.</p>}>
                <div class="flex items-end gap-2">
                  <WalletSelect label="From" wallets={w().wallets} value={pair().from} onChange={(id) => setPair((c) => pickWallet('from', id, c))} />
                  <button
                    type="button"
                    class="mb-1 rounded p-1.5 text-terminal-muted hover:bg-terminal-accent/40 hover:text-terminal-text"
                    aria-label="Swap wallets"
                    onClick={() => setPair((c) => ({ from: c.to, to: c.from }))}
                  >
                    <Icon icon={ArrowDownUp} size={16} />
                  </button>
                  <WalletSelect label="To" wallets={w().wallets} value={pair().to} onChange={(id) => setPair((c) => pickWallet('to', id, c))} />
                </div>
                <Show when={needsSymbol()}>
                  <label class="flex flex-col gap-1 text-xs" data-pm-transfer-symbol="">
                    <span class="text-terminal-muted">Pair</span>
                    <input
                      aria-label="Pair"
                      class="h-9 rounded-md border border-terminal-border bg-terminal-widget px-2 text-sm uppercase"
                      value={symbolText()}
                      onInput={(e) => setSymbolText(e.currentTarget.value)}
                      placeholder="BTC/USDT"
                    />
                  </label>
                </Show>
                <Show when={!balancesError()} fallback={<p class="text-xs text-red-500">{balancesError()}</p>}>
                  <div class="flex gap-2">
                    <label class="flex flex-1 flex-col gap-1 text-xs">
                      <span class="text-terminal-muted">Asset</span>
                      <select
                        aria-label="Asset"
                        class="h-9 rounded-md border border-terminal-border bg-terminal-widget px-2 text-sm"
                        disabled={assets().length === 0}
                        onChange={(e) => setCurrency(assets()[e.currentTarget.selectedIndex]?.currency ?? '')}
                      >
                        <For each={assets()}>{(a) => <option selected={a.currency === currency()}>{a.currency}</option>}</For>
                      </select>
                    </label>
                    <Show when={writable()}>
                    <label class="flex flex-[1.4] flex-col gap-1 text-xs">
                      <span class="flex justify-between text-terminal-muted">
                        Amount
                        <span>
                          {loadingBalances() ? 'Loading balances' : `Available ${fmtQty(available())} ${currency()}`}
                        </span>
                      </span>
                      <span class="flex gap-1">
                        <input
                          aria-label="Amount"
                          inputmode="decimal"
                          class="h-9 min-w-0 flex-1 rounded-md border border-terminal-border bg-terminal-widget px-2 text-sm tabular-nums"
                          value={amountText()}
                          onInput={(e) => setAmountText(e.currentTarget.value)}
                          placeholder="0"
                        />
                        <button type="button" class="rounded-md border border-terminal-border px-2 text-xs hover:bg-terminal-accent/40" onClick={() => setAmountText(plainDecimal(available()))}>
                          Max
                        </button>
                      </span>
                    </label>
                    </Show>
                  </div>
                  <p class="text-xs text-terminal-muted">
                    {walletText(pair().from)}: {fmtQty(holding('from'))} {currency()} → {walletText(pair().to)}: {fmtQty(holding('to'))} {currency()}
                  </p>
                </Show>
                <Show when={writable()}>
                <Show
                  when={confirming()}
                  fallback={
                    <button
                      type="button"
                      class="flex h-9 items-center justify-center gap-2 rounded-ui bg-brand text-sm text-brand-ink disabled:opacity-50"
                      disabled={!ready()}
                      title={problem() ?? undefined}
                      onClick={() => {
                        setResult(null);
                        setError(null);
                        setConfirming(true);
                      }}
                    >
                      <Icon icon={ArrowRightLeft} size={16} />
                      Transfer
                    </button>
                  }
                >
                  <div class="rounded-md border border-terminal-border bg-terminal-accent/20 p-3 text-xs" data-pm-transfer-confirm="">
                    <p class="mb-2 font-medium">Confirm transfer</p>
                    <p class="mb-3">
                      Move {plainDecimal(amount() ?? 0)} {currency()} from {walletText(pair().from)} to {walletText(pair().to)} of {account()?.label || account()?.exchange}?
                    </p>
                    <div class="flex justify-end gap-2">
                      <button type="button" class="rounded px-3 py-1 hover:bg-terminal-accent/40" onClick={() => setConfirming(false)}>
                        Cancel
                      </button>
                      <button type="button" class="flex items-center gap-1 rounded-ui bg-brand px-3 py-1 text-brand-ink disabled:opacity-50" disabled={sending() || !ready()} onClick={() => void send()}>
                        <Show when={sending()}>
                          <Icon icon={LoaderCircle} size={12} class="animate-spin" />
                        </Show>
                        Transfer
                      </button>
                    </div>
                  </div>
                </Show>
                </Show>
                <Show when={result()}>
                  {(r) => {
                    // ok (or no status) moved the funds; pending is under way; anything else did not move them.
                    const st = () => r().status;
                    const done = () => !st() || st() === 'ok';
                    return (
                      <p class={['text-xs', done() ? 'text-terminal-positive' : st() === 'pending' ? 'text-amber-500' : 'text-red-500']} data-pm-transfer-result="">
                        {done() ? 'Moved' : st() === 'pending' ? 'Transfer pending:' : `Transfer ${st()}:`} {plainDecimal(r().amount)} {r().currency} from {walletText(r().from, r().symbol)} to {walletText(r().to, r().symbol)}
                        {r().id ? `. Transfer ${r().id}.` : '.'}
                      </p>
                    );
                  }}
                </Show>
                <Show when={error()}>
                  <p class="text-xs text-red-500" data-pm-transfer-error="">
                    Not moved: {error()}
                  </p>
                </Show>
              </Show>
            )}
          </Show>
        </div>
      </Show>
    </Show>
  );
}

export function AccountSelect(props: { accounts: readonly ExchangeAccount[]; value: string; onChange: (id: string) => void }) {
  return (
    <label class="flex flex-col gap-1 text-xs">
      <span class="text-terminal-muted">Account</span>
      <select
        aria-label="Account"
        class="h-9 rounded-md border border-terminal-border bg-terminal-widget px-2 text-sm"
        onChange={(e) => {
          const a = props.accounts[e.currentTarget.selectedIndex];
          if (a) props.onChange(a.id);
        }}
      >
        <For each={props.accounts}>
          {(a) => (
            <option selected={a.id === props.value}>
              {a.label || a.exchange} ({a.exchange}){a.sandbox ? ', sandbox' : ''}{canTrade(a) ? '' : ', read only'}
            </option>
          )}
        </For>
      </select>
    </label>
  );
}

function WalletSelect(props: { label: string; wallets: readonly { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <label class="flex flex-1 flex-col gap-1 text-xs">
      <span class="text-terminal-muted">{props.label}</span>
      <select
        aria-label={props.label}
        class="h-9 rounded-md border border-terminal-border bg-terminal-widget px-2 text-sm"
        onChange={(e) => {
          const w = props.wallets[e.currentTarget.selectedIndex];
          if (w) props.onChange(w.id);
        }}
      >
        <For each={props.wallets}>{(w) => <option selected={w.id === props.value}>{w.label}</option>}</For>
      </select>
    </label>
  );
}
