import { For, Show, createSignal, untrack } from 'solid-js';
import { KeyRound } from 'lucide';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import { formatDay } from '../../lib/time';
import type { Bus } from '../../sync/bus';
import { Icon } from '../../ui/Icon';
import { createChange } from './change';
import { Field, FormError, KeyFields, SubmitButton, Toggle, createKeyInputs, field, quietButton } from './fields';

/** Exchanges offered first; any ccxt id can be typed. */
const EXCHANGES = ['binance', 'bybit', 'okx', 'bitget', 'kucoin', 'gate', 'mexc', 'htx', 'kraken', 'coinbase', 'bingx', 'bitmart'];

/** Adds an account to a key source of the server. */
export function AddAccount(props: {
  bus: Bus;
  source: string;
  /** Absent when there is nothing to go back to. */
  onCancel?: (() => void) | undefined;
  onSaved: (account: ExchangeAccount) => void;
  onSignedOut: () => void;
}) {
  const [exchange, setExchange] = createSignal('binance');
  const [label, setLabel] = createSignal('');
  const [readOnly, setReadOnly] = createSignal(false);
  const change = createChange(() => props.onSignedOut());
  const inputs = createKeyInputs();
  const keychain = () => props.source === 'keychain';

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const keys = inputs.read();
    if (typeof keys === 'string') return change.fail(keys);
    // Taken before the request: the handler belongs to the identity that sent it.
    const saved = props.onSaved;
    void change.run(async () => {
      const account = await props.bus.query('accounts.create', {
        source: props.source,
        exchange: exchange().trim().toLowerCase(),
        ...(label().trim() ? { label: label().trim() } : {}),
        ...keys,
        read_only: readOnly(),
      });
      inputs.clear();
      setLabel('');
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
      <KeyFields inputs={inputs} exchange={exchange()} />
      <Toggle label="Read only" text="Read only" title="The terminal never trades through a read-only account" checked={readOnly()} onChange={setReadOnly} />
      <FormError text={change.error()} />
      <div class="flex items-center gap-2">
        <SubmitButton busy={change.busy()}>{keychain() ? 'Save to the keychain' : 'Add account'}</SubmitButton>
        <Show when={props.onCancel}>
          {(cancel) => (
            <button type="button" class={quietButton} onClick={() => cancel()()}>
              Cancel
            </button>
          )}
        </Show>
      </div>
      <p class="text-xs text-terminal-muted">
        Use keys without withdrawal rights. They go to the {keychain() ? 'local server' : 'server'} once and never come back to the page.
      </p>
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
  const [readOnly, setReadOnly] = createSignal(untrack(() => props.account.read_only));
  const [replacing, setReplacing] = createSignal(false);
  const change = createChange(() => props.onSignedOut());
  const inputs = createKeyInputs();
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
    const edit = {
      ...(name !== (account.label ?? '') ? { label: name } : {}),
      ...(readOnly() !== account.read_only ? { read_only: readOnly() } : {}),
      // A new key without a passphrase does not keep the old key's one.
      ...(keys ? { password: '', ...keys } : {}),
    };
    if (Object.keys(edit).length === 0) return props.onCancel();
    const saved = props.onSaved;
    void change.run(async () => {
      const answer = await props.bus.query('accounts.update', { account_id: account.id, ...edit });
      inputs.clear();
      // The answer leaves out what the edit did not touch (the date, the key's last characters).
      saved({ ...account, ...answer }, keys !== null);
    });
  };

  return (
    <form class="space-y-2 border-t border-terminal-border/60 pt-2" onSubmit={submit} onInput={change.clear} autocomplete="off" data-pm-edit-account="">
      <Field label="Name">
        <input class={field} value={label()} maxlength={64} onInput={(e) => setLabel(e.currentTarget.value)} aria-label="New account name" />
      </Field>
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
