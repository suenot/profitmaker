import { For, Show, createSignal, untrack } from 'solid-js';
import { KeyRound } from 'lucide';
import type { CommandOutput, ExchangeAccount } from '@profitmaker/types/contract';
import { formatDay } from '../../lib/time';
import type { Bus } from '../../sync/bus';
import { Icon } from '../../ui/Icon';
import { createChange } from './change';
import { Field, FormError, KeyFields, SubmitButton, Toggle, createKeyInputs, field, needsSubAccount, quietButton, unsupportedCredentials } from './fields';

/** Exchanges offered first; any ccxt id can be typed. */
const EXCHANGES = ['binance', 'bybit', 'okx', 'bitget', 'kucoin', 'gate', 'mexc', 'htx', 'kraken', 'coinbase', 'bingx', 'bitmart'];

/** Exchanges the trading sandbox answers as; the server sends their sandbox keys there. */
const SANDBOXED = new Set(['binance', 'bybit', 'okx']);

type Source = CommandOutput<'accounts.sources'>['sources'][number];

/** What each place means for the person choosing one. */
const ABOUT: Record<string, string> = {
  auth: 'Works in every terminal you sign in to with MarketMaker.',
  db: 'Encrypted, and works only on this server.',
  keychain: 'Stays on this computer.',
};

/** Adds an account to a key source of the server; the user picks one where there are several. */
export function AddAccount(props: {
  bus: Bus;
  /** The writable sources, at least one. */
  sources: readonly Source[];
  /** Absent when there is nothing to go back to. */
  onCancel?: (() => void) | undefined;
  onSaved: (account: ExchangeAccount) => void;
  onSignedOut: () => void;
}) {
  const [exchange, setExchange] = createSignal('binance');
  const [label, setLabel] = createSignal('');
  const [subAccount, setSubAccount] = createSignal('');
  const [readOnly, setReadOnly] = createSignal(false);
  const change = createChange(() => props.onSignedOut());
  const inputs = createKeyInputs();
  const [picked, setPicked] = createSignal<string | null>(null);
  /** The place of the new account: the picked one while the server still has it, else its first. */
  const place = () => (props.sources.some((s) => s.id === picked()) ? picked()! : (props.sources[0]?.id ?? ''));
  const keychain = () => place() === 'keychain';
  const wantsSubAccount = () => needsSubAccount(exchange());
  const missingCredentials = () => unsupportedCredentials(exchange());
  const isUnsupported = () => missingCredentials().length > 0;

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    if (isUnsupported()) return;
    const keys = inputs.read();
    if (typeof keys === 'string') return change.fail(keys);
    const sub = wantsSubAccount() ? subAccount().trim() : '';
    if (wantsSubAccount() && !readOnly() && !sub) {
      return change.fail('Enter the sub-account name, or mark the account read only.');
    }
    // Taken before the request: the handler belongs to the identity that sent it.
    const saved = props.onSaved;
    void change.run(async () => {
      const account = await props.bus.query('accounts.create', {
        source: place(),
        exchange: exchange().trim().toLowerCase(),
        ...(label().trim() ? { label: label().trim() } : {}),
        ...keys,
        ...(sub ? { sub_account: sub } : {}),
        read_only: readOnly(),
      });
      inputs.clear();
      setLabel('');
      setSubAccount('');
      setReadOnly(false);
      saved(account);
    });
  };

  return (
    <form class="space-y-2 rounded-ui border border-terminal-border p-3" onSubmit={submit} onInput={change.clear} autocomplete="off" data-pm-add-account="">
      <div class="flex items-center gap-2 font-medium text-terminal-text">
        <Icon icon={KeyRound} size={14} class="text-terminal-muted" />
        Add an account
      </div>
      <div class="grid grid-cols-2 gap-2">
        <Field label="Exchange">
          <input class={field} list="pm-exchanges" value={exchange()} onInput={(e) => setExchange(e.currentTarget.value)} aria-label="Exchange" />
          <datalist id="pm-exchanges">
            <For each={EXCHANGES}>{(x) => <option value={x} />}</For>
          </datalist>
        </Field>
        <Field label="Name">
          <input class={field} value={label()} maxlength={64} placeholder="Main" onInput={(e) => setLabel(e.currentTarget.value)} aria-label="Account name" />
        </Field>
      </div>
      <Show when={props.sources.length > 1}>
        <fieldset class="space-y-1.5" data-pm-account-place="">
          <legend class="mb-1 text-xs text-terminal-muted">Keep the keys in</legend>
          <For each={props.sources}>
            {(s) => (
              <label class="flex cursor-pointer items-start gap-2 rounded-ui border border-terminal-border px-2 py-1.5 hover:bg-terminal-accent/30 has-[:checked]:bg-terminal-accent/30 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/50">
                <input type="radio" name="pm-account-place" class="mt-0.5 accent-brand" value={s.id} checked={place() === s.id} onChange={() => setPicked(s.id)} />
                <span class="min-w-0">
                  <span class="block text-terminal-text">{s.label}</span>
                  <Show when={ABOUT[s.id]}>{(text) => <span class="block text-xs text-terminal-muted">{text()}</span>}</Show>
                </span>
              </label>
            )}
          </For>
        </fieldset>
      </Show>
      <Show
        when={!isUnsupported()}
        fallback={
          <p role="alert" class="text-xs text-terminal-negative" data-pm-exchange-unsupported="">
            {exchange().trim().toLowerCase()} accounts are not supported yet (requires {missingCredentials().join(', ')}).
          </p>
        }
      >
        <KeyFields inputs={inputs} exchange={exchange()} />
        <Show when={SANDBOXED.has(exchange().trim().toLowerCase())}>
          <p class="text-xs text-terminal-muted">
            For virtual money, use a <a class="underline" href="https://sandbox.marketmaker.cc" target="_blank" rel="noopener noreferrer">sandbox</a> key as both the API key and the secret, and as the passphrase on OKX.
          </p>
        </Show>
        <Show when={wantsSubAccount()}>
          <Field label="Sub-account">
            <input
              class={field}
              value={subAccount()}
              maxlength={128}
              placeholder="sub1"
              autocomplete="off"
              spellcheck={false}
              onInput={(e) => setSubAccount(e.currentTarget.value)}
              aria-label="Sub-account"
            />
          </Field>
        </Show>
        <Toggle label="Read only" text="Read only" title="The terminal never trades through a read-only account" checked={readOnly()} onChange={setReadOnly} />
      </Show>
      <FormError text={change.error()} />
      <div class="flex items-center gap-2">
        <SubmitButton busy={change.busy()} disabled={isUnsupported()}>{keychain() ? 'Save to the keychain' : 'Add account'}</SubmitButton>
        <Show when={props.onCancel}>
          {(cancel) => (
            <button type="button" class={quietButton} onClick={() => cancel()()}>
              Cancel
            </button>
          )}
        </Show>
      </div>
      <Show when={!isUnsupported()}>
        <p class="text-xs text-terminal-muted">
          Use keys without withdrawal rights. They go to the {keychain() ? 'local server' : 'server'} once and never come back to the page.
        </p>
      </Show>
    </form>
  );
}

/** Renames an account, changes whether it only reads, or replaces its keys. */
export function EditAccount(props: {
  bus: Bus;
  account: ExchangeAccount;
  tz: string;
  onCancel: () => void;
  onSaved: (account: ExchangeAccount, newKeys: boolean) => void;
  onSignedOut: () => void;
}) {
  // The values at opening: a refresh of the list must not undo what is typed.
  const [label, setLabel] = createSignal(untrack(() => props.account.label ?? ''));
  const [subAccount, setSubAccount] = createSignal('');
  const [readOnly, setReadOnly] = createSignal(untrack(() => props.account.read_only));
  const [removing, setRemoving] = createSignal(false);
  const [replacing, setReplacing] = createSignal(false);
  const change = createChange(() => props.onSignedOut());
  const inputs = createKeyInputs();
  const wantsSubAccount = () => needsSubAccount(props.account.exchange);
  /** A place that cannot tell may hold one. */
  const mayHaveSubAccount = () => props.account.has_sub_account ?? true;
  const about = () =>
    [
      props.account.created_ts_us === undefined ? '' : `Added ${formatDay(props.account.created_ts_us, props.tz)}.`,
      props.account.key_suffix ? `The API key ends in ${props.account.key_suffix}.` : '',
    ]
      .filter(Boolean)
      .join(' ');

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const account = props.account;
    const keys = replacing() ? inputs.read() : null;
    if (typeof keys === 'string') return change.fail(keys);
    const name = label().trim();
    const sub = wantsSubAccount() && !removing() ? subAccount().trim() : '';
    const edit = {
      ...(name !== (account.label ?? '') ? { label: name } : {}),
      ...(readOnly() !== account.read_only ? { read_only: readOnly() } : {}),
      ...(sub || (wantsSubAccount() && removing()) ? { sub_account: sub } : {}),
      // A new key without a passphrase does not keep the old key's one.
      ...(keys ? { password: '', ...keys } : {}),
    };
    if (Object.keys(edit).length === 0) return props.onCancel();
    const saved = props.onSaved;
    void change.run(async () => {
      const answer = await props.bus.query('accounts.update', { account_id: account.id, ...edit });
      inputs.clear();
      setSubAccount('');
      // The answer leaves out what the edit did not touch (the date, the key's last characters).
      // Replacing the keys decides afresh whether the account trades on the sandbox.
      const { sandbox: _prevSandbox, ...withoutSandbox } = account;
      saved({ ...(keys !== null ? withoutSandbox : account), ...answer }, keys !== null);
    });
  };

  return (
    <form class="space-y-2 border-t border-terminal-border/60 pt-2" onSubmit={submit} onInput={change.clear} autocomplete="off" data-pm-edit-account="">
      <Field label="Name">
        <input class={field} value={label()} maxlength={64} onInput={(e) => setLabel(e.currentTarget.value)} aria-label="New account name" />
      </Field>
      <Show when={wantsSubAccount()}>
        <Field label="Sub-account">
          <input
            class={field}
            value={subAccount()}
            maxlength={128}
            placeholder={props.account.has_sub_account === false ? 'None stored' : 'Leave empty to keep current'}
            disabled={removing()}
            autocomplete="off"
            spellcheck={false}
            onInput={(e) => setSubAccount(e.currentTarget.value)}
            aria-label="Sub-account"
          />
        </Field>
        <Show when={props.account.has_sub_account}>
          <p class="text-xs text-terminal-muted">A sub-account name is stored. It is never shown here.</p>
        </Show>
        <Show when={mayHaveSubAccount() || removing()}>
          <Toggle label="Remove the stored sub-account" text="Remove the stored sub-account" title="Orders and transfers of this exchange need one" checked={removing()} onChange={setRemoving} />
        </Show>
      </Show>
      <Toggle label="Only read through this account" text="Read only" title="The terminal never trades through a read-only account" checked={readOnly()} onChange={setReadOnly} />
      <Toggle label="Replace the API key" text="Replace the API key" checked={replacing()} onChange={setReplacing} />
      <Show when={about()}>{(text) => <p class="text-xs text-terminal-muted">{text()}</p>}</Show>
      <Show when={replacing()}>
        <KeyFields inputs={inputs} exchange={props.account.exchange} prefix="New" />
      </Show>
      <FormError text={change.error()} />
      <div class="flex items-center gap-2">
        <SubmitButton busy={change.busy()}>Save changes</SubmitButton>
        <button type="button" class={quietButton} onClick={() => props.onCancel()}>
          Cancel
        </button>
      </div>
    </form>
  );
}
