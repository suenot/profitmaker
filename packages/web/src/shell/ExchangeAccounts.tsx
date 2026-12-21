import { For, Show, createSignal } from 'solid-js';
import { KeyRound, LoaderCircle, Trash2 } from 'lucide';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { Switch } from '../ui/controls';

/** Exchanges offered first; any ccxt id can be typed. */
const EXCHANGES = ['binance', 'bybit', 'okx', 'bitget', 'kucoin', 'gate', 'mexc', 'htx', 'kraken', 'coinbase', 'bingx', 'bitmart'];
const logo = (exchange: string) => `https://logos.marketmaker.cc/exchange-logos/sm/${exchange}.webp`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const field = 'w-full rounded-ui border border-terminal-border bg-terminal-widget px-2 py-1.5 text-sm text-terminal-text outline-none focus-visible:ring-2 focus-visible:ring-brand/50';

/**
 * Exchange accounts of a local install: their keys live in this computer's
 * keychain (accounts.create, contract 1.10.0). The key fields are not kept in
 * any state of the page: they are read from the inputs once, sent to the
 * server and cleared. Accounts of a MarketMaker sign-in are listed and
 * managed in that account.
 */
export default function ExchangeAccounts(props: { open: boolean; onOpenChange: (open: boolean) => void; bus: Bus }) {
  const [exchange, setExchange] = createSignal('binance');
  const [label, setLabel] = createSignal('');
  const [readOnly, setReadOnly] = createSignal(false);
  const [passphrase, setPassphrase] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // A refresh that failed after a change went through: the change stands, only the list may be behind.
  const [stale, setStale] = createSignal<string | null>(null);
  // Refreshes can overlap: only the newest one sets or clears the warning.
  let refreshes = 0;
  const refresh = () => {
    const seq = ++refreshes;
    return props.bus.reloadAccounts().then(
      () => seq === refreshes && setStale(null),
      (err: unknown) => seq === refreshes && setStale(`The list could not be refreshed: ${message(err)}`),
    );
  };
  const [asking, setAsking] = createSignal<string | null>(null);
  let keyInput: HTMLInputElement | undefined;
  let secretInput: HTMLInputElement | undefined;
  let passInput: HTMLInputElement | undefined;

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (busy()) return;
    const apiKey = keyInput?.value.trim() ?? '';
    const secret = secretInput?.value.trim() ?? '';
    const password = passInput?.value.trim() ?? '';
    if (!apiKey || !secret) return setError('An API key and a secret are needed.');
    setBusy(true);
    setError(null);
    try {
      const account = await props.bus.query('accounts.create', {
        source: 'keychain',
        exchange: exchange().trim().toLowerCase(),
        ...(label().trim() ? { label: label().trim() } : {}),
        api_key: apiKey,
        secret,
        ...(passphrase() && password ? { password } : {}),
        read_only: readOnly(),
      });
      for (const input of [keyInput, secretInput, passInput]) if (input) input.value = '';
      setLabel('');
      setReadOnly(false);
      props.bus.upsertAccount(account);
      void refresh();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError(null);
    try {
      await props.bus.query('accounts.remove', { account_id: id });
      setAsking(null);
      props.bus.dropAccount(id);
      void refresh();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Exchange accounts" description="Their keys stay in this computer's keychain and are used only by the local server." testid="exchange-accounts">
      <div class="space-y-4 text-sm" data-pm-exchange-accounts="">
        <div class="space-y-1">
          <Show when={props.bus.accounts().length > 0} fallback={<p class="text-terminal-muted">No accounts yet.</p>}>
            <For each={props.bus.accounts()}>
              {(a) => (
                <div class="flex items-center gap-2 rounded-ui border border-terminal-border/60 px-2 py-1.5" data-pm-exchange-account={a.id}>
                  <img src={logo(a.exchange)} alt="" class="h-5 w-5 rounded-full" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-terminal-text">{a.label ?? a.exchange}</div>
                    <div class="truncate text-xs text-terminal-muted">
                      {a.exchange}
                      {a.read_only ? ' · read only' : ''}
                      {a.source === 'keychain' ? ' · keychain' : a.shared ? ' · shared' : ''}
                    </div>
                  </div>
                  <Show when={a.source === 'keychain'}>
                    <Show
                      when={asking() === a.id}
                      fallback={
                        <button type="button" class="rounded p-1 text-terminal-muted hover:bg-terminal-negative/15 hover:text-terminal-negative" title="Remove the account and its keys" aria-label={`Remove ${a.label ?? a.exchange}`} onClick={() => setAsking(a.id)}>
                          <Icon icon={Trash2} size={14} />
                        </button>
                      }
                    >
                      <span class="text-xs text-terminal-muted">Remove?</span>
                      <button type="button" class="rounded px-2 py-0.5 text-xs text-terminal-negative hover:bg-terminal-negative/15" disabled={busy()} onClick={() => void remove(a.id)}>
                        Remove
                      </button>
                      <button type="button" class="rounded px-2 py-0.5 text-xs text-terminal-muted hover:bg-terminal-accent/40" onClick={() => setAsking(null)}>
                        Keep
                      </button>
                    </Show>
                  </Show>
                </div>
              )}
            </For>
          </Show>
        </div>

        <form class="space-y-2 rounded-ui border border-terminal-border p-3" onSubmit={(e) => void add(e)} autocomplete="off" data-pm-add-account="">
          <div class="flex items-center gap-2 font-medium text-terminal-text">
            <Icon icon={KeyRound} size={14} class="text-terminal-muted" />
            Add an account
          </div>
          <div class="grid grid-cols-2 gap-2">
            <label class="space-y-1">
              <span class="text-xs text-terminal-muted">Exchange</span>
              <input class={field} list="pm-exchanges" value={exchange()} onInput={(e) => setExchange(e.currentTarget.value)} aria-label="Exchange" />
              <datalist id="pm-exchanges">
                <For each={EXCHANGES}>{(x) => <option value={x} />}</For>
              </datalist>
            </label>
            <label class="space-y-1">
              <span class="text-xs text-terminal-muted">Name</span>
              <input class={field} value={label()} maxlength={64} placeholder="Main" onInput={(e) => setLabel(e.currentTarget.value)} aria-label="Account name" />
            </label>
          </div>
          <label class="block space-y-1">
            <span class="text-xs text-terminal-muted">API key</span>
            <input ref={(el) => (keyInput = el)} class={field} type="password" autocomplete="off" spellcheck={false} aria-label="API key" />
          </label>
          <label class="block space-y-1">
            <span class="text-xs text-terminal-muted">Secret</span>
            <input ref={(el) => (secretInput = el)} class={field} type="password" autocomplete="off" spellcheck={false} aria-label="Secret" />
          </label>
          <Show when={passphrase()}>
            <label class="block space-y-1">
              <span class="text-xs text-terminal-muted">Passphrase</span>
              <input ref={(el) => (passInput = el)} class={field} type="password" autocomplete="off" spellcheck={false} aria-label="Passphrase" />
            </label>
          </Show>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-terminal-text">
            <span class="flex items-center gap-2" title="OKX, KuCoin and some others add a passphrase to the key">
              <Switch label="Needs a passphrase" checked={passphrase()} onChange={setPassphrase} />
              Needs a passphrase
            </span>
            <span class="flex items-center gap-2" title="The terminal never trades through read-only keys">
              <Switch label="Read only" checked={readOnly()} onChange={setReadOnly} />
              Read only
            </span>
          </div>
          <Show when={error()}>{(e) => <p class="text-xs text-red-500">{e()}</p>}</Show>
          <Show when={stale()}>{(s) => <p class="text-xs text-amber-500">{s()}</p>}</Show>
          <button type="submit" class="flex w-full items-center justify-center gap-2 rounded-ui bg-brand px-3 py-1.5 text-sm font-medium text-brand-ink hover:opacity-90 disabled:opacity-50" disabled={busy()}>
            <Show when={busy()}>
              <Icon icon={LoaderCircle} size={14} class="animate-spin" />
            </Show>
            Save to the keychain
          </button>
          <p class="text-xs text-terminal-muted">Use keys without withdrawal rights. They go to the local server once and never come back to the page.</p>
        </form>
      </div>
    </Sheet>
  );
}
