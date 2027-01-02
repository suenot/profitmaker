import { Show, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { LoaderCircle } from 'lucide';
import { Icon } from '../../ui/Icon';
import { Switch } from '../../ui/controls';

export const field =
  'w-full rounded-ui border border-terminal-border bg-terminal-widget px-2 py-1.5 text-sm text-terminal-text outline-none focus-visible:ring-2 focus-visible:ring-brand/50';
export const quietButton = 'rounded-ui px-2 py-1 text-xs text-terminal-muted hover:bg-terminal-accent/40 hover:text-terminal-text disabled:opacity-50';

/** Exchanges whose API keys come with a passphrase. */
const WITH_PASSPHRASE = new Set(['okx', 'kucoin', 'kucoinfutures', 'bitget']);

/** Exchanges whose orders and transfers take the name of a sub-account. */
const WITH_SUB_ACCOUNT = new Set(['cex']);

/** Exchanges whose required ccxt credentials this form cannot collect yet (#466). */
const UNSUPPORTED_CREDENTIALS: ReadonlyMap<string, readonly string[]> = new Map([
  ['aster', ['privateKey']],
  ['coinmate', ['uid']],
  ['cryptomus', ['uid']],
  ['derive', ['privateKey', 'walletAddress']],
  ['extended', ['privateKey']],
  ['grvt', ['privateKey']],
  ['hibachi', ['accountId', 'privateKey']],
  ['hyperliquid', ['privateKey', 'walletAddress']],
  ['kalshi', ['privateKey']],
  ['lighter', ['privateKey']],
  ['modetrade', ['accountId']],
  ['nado', ['privateKey', 'walletAddress']],
  ['ndax', ['login', 'uid']],
  ['pacifica', ['privateKey']],
  ['paradex', ['privateKey', 'walletAddress']],
  ['polymarket', ['privateKey']],
  ['revolutx', ['privateKey']],
  ['woofipro', ['accountId']],
]);

export const needsSubAccount = (exchange: string): boolean => WITH_SUB_ACCOUNT.has(exchange.trim().toLowerCase());

export const unsupportedCredentials = (exchange: string): readonly string[] =>
  UNSUPPORTED_CREDENTIALS.get(exchange.trim().toLowerCase()) ?? [];

export interface Keys {
  api_key: string;
  secret: string;
  password?: string;
}

export type KeyInputs = ReturnType<typeof createKeyInputs>;

/**
 * The key inputs of one form. What is typed there stays in the inputs: it is
 * never put in a signal, a store or the browser's storage. read() is called
 * once, for the request, and clear() empties the inputs after it.
 */
export function createKeyInputs() {
  const el: Partial<Record<'key' | 'secret' | 'pass', HTMLInputElement>> = {};
  const value = (k: keyof typeof el) => (el[k]?.isConnected ? el[k].value.trim() : '');
  return {
    ref: (k: keyof typeof el) => (node: HTMLInputElement) => void (el[k] = node),
    empty: () => !value('key') && !value('secret') && !value('pass'),
    /** The keys, or what is missing. */
    read(): Keys | string {
      const [api_key, secret, password] = [value('key'), value('secret'), value('pass')];
      if (!api_key || !secret) return 'An API key and a secret are needed.';
      if (el.pass?.isConnected && !password) return 'Enter the passphrase of this key, or switch it off.';
      return { api_key, secret, ...(password ? { password } : {}) };
    },
    clear() {
      for (const input of Object.values(el)) input.value = '';
    },
  };
}

/** API key, secret and, where the exchange has one, the passphrase. */
export function KeyFields(props: { inputs: KeyInputs; exchange: string; prefix?: string }) {
  // A memo: only another answer moves the switch, not every new copy of the account.
  const usual = createMemo(() => WITH_PASSPHRASE.has(props.exchange.trim().toLowerCase()));
  const [passphrase, setPassphrase] = createSignal(() => usual());
  const name = (label: string) => (props.prefix ? `${props.prefix} ${label}` : label);
  return (
    <>
      <Field label="API key">
        <input ref={props.inputs.ref('key')} class={field} type="password" autocomplete="off" spellcheck={false} aria-label={name('API key')} />
      </Field>
      <Field label="Secret">
        <input ref={props.inputs.ref('secret')} class={field} type="password" autocomplete="off" spellcheck={false} aria-label={name('Secret')} />
      </Field>
      <Show when={passphrase()}>
        <Field label="Passphrase">
          <input ref={props.inputs.ref('pass')} class={field} type="password" autocomplete="off" spellcheck={false} aria-label={name('Passphrase')} />
        </Field>
      </Show>
      <Toggle label={name('Needs a passphrase')} text="Needs a passphrase" title="OKX, KuCoin, Bitget and some others add a passphrase to the key" checked={passphrase()} onChange={setPassphrase} />
    </>
  );
}

export function Field(props: { label: string; children: JSX.Element }) {
  return (
    <label class="block space-y-1">
      <span class="text-xs text-terminal-muted">{props.label}</span>
      {props.children}
    </label>
  );
}

export function Toggle(props: { label: string; text: string; title?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div class="flex items-center gap-2 text-xs text-terminal-text" title={props.title}>
      <Switch label={props.label} checked={props.checked} onChange={props.onChange} />
      {props.text}
    </div>
  );
}

export function FormError(props: { text: string | null }) {
  return <Show when={props.text}>{(t) => <p role="alert" class="text-xs text-terminal-negative">{t()}</p>}</Show>;
}

export function SubmitButton(props: { busy: boolean; disabled?: boolean; children: JSX.Element }) {
  return (
    <button type="submit" class="flex w-full items-center justify-center gap-2 rounded-ui bg-brand px-3 py-1.5 text-sm font-medium text-brand-ink hover:opacity-90 disabled:opacity-50" disabled={props.busy || props.disabled}>
      <Show when={props.busy}>
        <Icon icon={LoaderCircle} size={14} class="animate-spin" />
      </Show>
      {props.children}
    </button>
  );
}
