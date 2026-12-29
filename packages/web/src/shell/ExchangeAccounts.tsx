import { For, Match, Show, Switch, createEffect, createSignal } from 'solid-js';
import { LogIn, Pencil, Plus, Share2, Trash2 } from 'lucide';
import type { IconNode } from 'lucide';
import type { CommandOutput, ExchangeAccount } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import { SandboxMark } from '../ui/SandboxMark';
import { Sheet } from '../ui/Sheet';
import { AddAccount, EditAccount } from './accounts/AccountForms';
import { ShareAccount } from './accounts/ShareAccount';
import { createChange, message } from './accounts/change';
import { FormError, quietButton } from './accounts/fields';

export type Source = CommandOutput<'accounts.sources'>['sources'][number];
type Task = { id: string; kind: 'edit' | 'share' | 'remove' };

/** The sign-in of the page; a local install has none. */
export interface AccountSession {
  state: 'in' | 'out' | 'expired';
  /** An account of this server (an email and a password), not a MarketMaker one. */
  here?: boolean;
  signIn: () => void;
}

/** A label of the server inside a sentence: "This computer's keychain" as "this computer's keychain". */
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** Where an account's keys are, in a word or two for its row. */
const PLACE: Record<string, string> = { keychain: 'keychain', keybook: 'KeyBook', db: 'server database', env: 'server settings', auth: 'MarketMaker account' };
const HOW_TO = 'https://github.com/suenot/profitmaker/blob/master/docs/key-sources.md';
const logo = (exchange: string) => `https://logos.marketmaker.cc/exchange-logos/sm/${exchange}.webp`;

/**
 * The user's exchange accounts, in the key sources the server has for them
 * (accounts.sources): this computer's keychain or the owner's KeyBook vault on
 * a local install, the MarketMaker account with a sign-in, the database or the
 * settings of a self-hosted server. Accounts are added, edited, removed
 * and, where the source can, shared here. Keys are typed into plain inputs,
 * sent to the server once and cleared; the page never gets them back.
 */
export default function ExchangeAccounts(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bus: Bus;
  /** The identity whose accounts these are; answers for an earlier one are dropped. */
  identity: () => string | null;
  session?: AccountSession | undefined;
  tz: string;
  /** An account got new keys: what was read with the old ones is out of date. */
  onNewKeys?: () => void;
}) {
  const [sources, setSources] = createSignal<readonly Source[] | null>(null);
  const [unread, setUnread] = createSignal<string | null>(null);
  // A refresh that failed after a change went through: the change stands, only the list may be behind.
  const [stale, setStale] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const [task, setTask] = createSignal<Task | null>(null);
  // The server refused the sign-in the page still holds (it was ended elsewhere).
  const [refused, setRefused] = createSignal(false);
  const session = (): AccountSession | null => {
    const s = props.session;
    if (!s) return null;
    return refused() && s.state === 'in' ? { ...s, state: 'expired' } : s;
  };
  const signedOut = () => void (props.session && setRefused(true));

  // Refreshes can overlap: only the newest one sets or clears the warning.
  let refreshes = 0;
  const refresh = () => {
    const seq = ++refreshes;
    return props.bus.reloadAccounts().then(
      () => void (seq === refreshes && setStale(null)),
      (err: unknown) => void (seq === refreshes && setStale(`The list could not be refreshed: ${message(err)}`)),
    );
  };
  let reads = 0;
  const load = () => {
    const seq = ++reads;
    setUnread(null);
    void refresh();
    props.bus.query('accounts.sources', {}).then(
      (r) => void (seq === reads && setSources(r.sources)),
      (err: unknown) => {
        if (seq !== reads) return;
        if ((err as { code?: unknown }).code === 'UNAUTHORIZED') signedOut();
        setUnread(message(err));
      },
    );
  };
  createEffect(
    () => [props.open, props.identity(), props.session?.state] as const,
    ([open, identity, state], before) => {
      // A refreshed session is a new value with the same state: open forms stay.
      if (before && before[0] === open && before[1] === identity && before[2] === state) return;
      if (before && before[1] !== identity) setSources(null);
      // Closing drops half-filled forms, and the keys typed into them.
      setAdding(false);
      setTask(null);
      setRefused(false);
      if (open && (state ?? 'in') === 'in') load();
    },
  );

  /** Whether the list in hand is this identity's; until then nothing is said about it. */
  const known = () => props.bus.accountsOwner() === props.identity();
  const accounts = () => (known() ? props.bus.accounts() : []);
  /** Places that did not give their accounts, such as a locked vault: the rest of the list stands. */
  const unavailable = () => (known() ? (props.bus.accountsUnavailable() ?? []) : []);
  /** Where a new account can be kept. */
  const targets = () => sources()?.filter((s) => s.writable) ?? [];
  const fromSettings = () => sources()?.some((s) => s.id === 'env') === true;
  const fromKeybook = () => sources()?.some((s) => s.id === 'keybook') === true;
  const sourceOf = (a: ExchangeAccount) => (a.shared ? undefined : sources()?.find((s) => s.id === (a.source ?? 'auth') && s.writable));
  /** The place in an account's row: always when it is not the MarketMaker account, and that one too when there is a choice. */
  const placeOf = (a: ExchangeAccount) => {
    const id = a.source ?? 'auth';
    return a.shared || (id === 'auth' && (sources()?.length ?? 0) < 2) ? '' : (PLACE[id] ?? id);
  };
  const description = () => {
    const places = targets();
    // Accounts of the settings and of KeyBook are in the list too, and their keys are elsewhere.
    const keys = fromSettings() || fromKeybook() ? 'The keys you add' : 'Their keys';
    if (places.length > 1) return 'You choose where the keys of each account are kept. Only the server uses them.';
    if (places[0]?.id === 'keychain') return `${keys} stay in ${lowerFirst(places[0].label)} and are used only by the local server.`;
    if (places[0]?.id === 'db') return `${keys} are kept encrypted in the database of this server and are used only by the server.`;
    return props.session && !props.session.here ? 'Their keys are kept encrypted in your MarketMaker account and are used only by the server.' : undefined;
  };
  /** Applies a server answer, unless the page has moved on to another identity since this was called. */
  const forOwner = <A extends unknown[]>(apply: (...args: A) => void) => {
    const who = props.identity();
    return (...args: A) => {
      if (props.identity() === who) apply(...args);
    };
  };

  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Exchange accounts"
      description={description()}
      width="400px"
      testid="exchange-accounts"
    >
      <Show when={(session()?.state ?? 'in') === 'in'} fallback={<SignIn session={session()!} />}>
        <div class="space-y-4 p-4 text-sm" data-pm-exchange-accounts="">
          <div class="space-y-1">
            <Show when={accounts().length > 0} fallback={<p class="text-terminal-muted">{known() ? (unavailable().length > 0 ? 'No accounts to show.' : 'No accounts yet.') : stale() ? 'Your accounts are not here yet.' : 'Reading your accounts…'}</p>}>
              <For each={accounts()} keyed={(a) => a.id}>
                {(a) => (
                  <AccountRow
                    account={a()}
                    source={sourceOf(a())}
                    place={placeOf(a())}
                    bus={props.bus}
                    tz={props.tz}
                    task={task()?.id === a().id ? task()!.kind : null}
                    onTask={(kind) => {
                      setTask(kind && { id: a().id, kind });
                      if (kind) setAdding(false);
                    }}
                    onSaved={(account, newKeys) => {
                      props.bus.upsertAccount(account);
                      if (newKeys) props.onNewKeys?.();
                      void refresh();
                    }}
                    onRemoved={(id) => {
                      props.bus.dropAccount(id);
                      void refresh();
                    }}
                    forOwner={forOwner}
                    onSignedOut={signedOut}
                  />
                )}
              </For>
            </Show>
            <For each={unavailable()} keyed={(u) => u.source}>
              {(u) => (
                <p class="text-xs text-terminal-text" role="status" data-pm-accounts-unavailable={u().source}>
                  {u().message}.{' '}
                  <button type="button" class="underline underline-offset-2" onClick={() => void refresh()}>
                    Try again
                  </button>
                </p>
              )}
            </For>
            <Show when={stale()}>{(s) => <p class="text-xs text-terminal-muted">{s()}</p>}</Show>
          </div>

          <Switch>
            <Match when={unread()}>
              {(text) => (
                <p class="text-xs text-terminal-negative">
                  Accounts cannot be changed now: {text()}{' '}
                  <button type="button" class="underline" onClick={load}>
                    Try again
                  </button>
                </p>
              )}
            </Match>
            <Match when={sources() && targets().length === 0}>
              <Show when={!fromSettings() && !fromKeybook()}>
                <p class="text-xs text-terminal-muted">This server has no place to keep exchange keys, so accounts cannot be added here.</p>
              </Show>
            </Match>
            <Match when={targets().length > 0 && (adding() || (known() && accounts().length === 0 && unavailable().length === 0))}>
              {/* A field in use keeps the form open when the list arrives late. */}
              <div onFocusIn={() => setAdding(true)}>
                <AddAccount
                  bus={props.bus}
                  sources={targets()}
                  onCancel={accounts().length > 0 ? () => setAdding(false) : undefined}
                  onSaved={forOwner((account) => {
                    props.bus.upsertAccount(account);
                    setAdding(false);
                    void refresh();
                  })}
                  onSignedOut={signedOut}
                />
              </div>
            </Match>
            <Match when={targets().length > 0}>
              <button
                type="button"
                class="flex w-full items-center justify-center gap-2 rounded-ui border border-terminal-border px-3 py-1.5 text-sm text-terminal-text hover:bg-terminal-accent/40"
                data-pm-add-account-open=""
                onClick={() => {
                  setTask(null);
                  setAdding(true);
                }}
              >
                <Icon icon={Plus} size={14} />
                Add an account
              </button>
            </Match>
          </Switch>
          <Show when={fromKeybook()}>
            <p class="text-xs text-terminal-muted" data-pm-accounts-from-keybook="">
              Add accounts in KeyBook and they appear here. KeyBook asks you before it gives their keys.{' '}
              <a class="underline underline-offset-2 hover:text-terminal-text" href={`${HOW_TO}#keybook`} target="_blank" rel="noreferrer">
                How to add one
              </a>
            </p>
          </Show>
          <Show when={fromSettings()}>
            <p class="text-xs text-terminal-muted" data-pm-accounts-from-settings="">
              Whoever runs this server can also add accounts in its settings.{' '}
              <a class="underline underline-offset-2 hover:text-terminal-text" href={`${HOW_TO}#env`} target="_blank" rel="noreferrer">
                How to add one
              </a>
            </p>
          </Show>
        </div>
      </Show>
    </Sheet>
  );
}

function SignIn(props: { session: AccountSession }) {
  const expired = () => props.session.state === 'expired';
  return (
    <div class="space-y-3 p-4 text-sm" data-pm-accounts-sign-in="">
      <p class="text-terminal-text">
        {expired()
          ? 'Your sign-in has expired. Sign in again to see and change your exchange accounts.'
          : props.session.here
            ? 'Sign in to see your exchange accounts and add new ones.'
            : 'Exchange accounts belong to a MarketMaker account. Sign in to add yours.'}
      </p>
      <button type="button" class="flex w-full items-center justify-center gap-2 rounded-ui bg-brand px-3 py-1.5 text-sm font-medium text-brand-ink hover:opacity-90" onClick={() => props.session.signIn()}>
        <Icon icon={LogIn} size={14} />
        {expired() ? 'Sign in again' : 'Sign in'}
      </button>
    </div>
  );
}

function AccountRow(props: {
  account: ExchangeAccount;
  /** The source that lets its owner change the account; undefined for accounts shared with the user. */
  source: Source | undefined;
  /** Where its keys are, when that is worth saying. */
  place: string;
  bus: Bus;
  tz: string;
  task: Task['kind'] | null;
  onTask: (kind: Task['kind'] | null) => void;
  onSaved: (account: ExchangeAccount, newKeys: boolean) => void;
  onRemoved: (id: string) => void;
  forOwner: <A extends unknown[]>(apply: (...args: A) => void) => (...args: A) => void;
  onSignedOut: () => void;
}) {
  const name = () => props.account.label ?? props.account.exchange;
  const marks = () => {
    const a = props.account;
    const reads = a.read_only || (a.shared && a.access_level === 'read');
    return [a.exchange, reads ? 'read only' : '', a.shared ? 'shared with you' : props.place].filter(Boolean).join(' · ');
  };
  const removal = createChange(() => props.onSignedOut());
  const remove = () => {
    const id = props.account.id;
    const done = props.forOwner(() => {
      props.onTask(null);
      props.onRemoved(id);
    });
    void removal.run(async () => {
      await props.bus.query('accounts.remove', { account_id: id });
      done();
    });
  };
  const toggle = (kind: Task['kind']) => props.onTask(props.task === kind ? null : kind);

  return (
    <div class="space-y-2 rounded-ui border border-terminal-border/60 px-2 py-1.5" data-pm-exchange-account={props.account.id}>
      <div class="flex items-center gap-2">
        <img src={logo(props.account.exchange)} alt="" class="h-5 w-5 rounded-full" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="truncate text-terminal-text">{name()}</span>
            <Show when={props.account.sandbox}>
              <SandboxMark />
            </Show>
          </div>
          <div class="truncate text-xs text-terminal-muted">{marks()}</div>
        </div>
        <Show when={props.source}>
          {(source) => (
            <div class="flex shrink-0 items-center">
              <Show when={source().shareable}>
                <RowButton icon={Share2} label={`Share ${name()}`} title="Share the account" on={props.task === 'share'} onClick={() => toggle('share')} />
              </Show>
              <RowButton icon={Pencil} label={`Edit ${name()}`} title="Edit the account" on={props.task === 'edit'} onClick={() => toggle('edit')} />
              <RowButton icon={Trash2} label={`Remove ${name()}`} title="Remove the account and its keys" on={props.task === 'remove'} onClick={() => toggle('remove')} />
            </div>
          )}
        </Show>
      </div>
      <Switch>
        <Match when={props.source && props.task === 'edit'}>
          <EditAccount
            bus={props.bus}
            account={props.account}
            tz={props.tz}
            onCancel={() => props.onTask(null)}
            onSaved={props.forOwner((account, newKeys) => {
              props.onTask(null);
              props.onSaved(account, newKeys);
            })}
            onSignedOut={props.onSignedOut}
          />
        </Match>
        <Match when={props.source?.shareable && props.task === 'share'}>
          <ShareAccount bus={props.bus} account={props.account} onClose={() => props.onTask(null)} onChanged={props.forOwner((account) => props.onSaved(account, false))} onSignedOut={props.onSignedOut} />
        </Match>
        <Match when={props.source && props.task === 'remove'}>
          <div class="space-y-2 border-t border-terminal-border/60 pt-2" data-pm-remove-account="">
            <p class="text-xs text-terminal-muted">
              {props.source?.shareable ? 'Remove the account and its keys? People you shared it with lose access too.' : 'Remove the account and its keys?'}
            </p>
            <FormError text={removal.error()} />
            <div class="flex items-center gap-2">
              <button type="button" class="rounded-ui bg-terminal-negative/15 px-2 py-1 text-xs text-terminal-negative hover:bg-terminal-negative/25 disabled:opacity-50" disabled={removal.busy()} onClick={remove}>
                Remove
              </button>
              <button type="button" class={quietButton} onClick={() => props.onTask(null)}>
                Keep
              </button>
            </div>
          </div>
        </Match>
      </Switch>
    </div>
  );
}

function RowButton(props: { icon: IconNode; label: string; title: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      class={`rounded p-1.5 hover:bg-terminal-accent/40 hover:text-terminal-text ${props.on ? 'bg-terminal-accent/40 text-terminal-text' : 'text-terminal-muted'}`}
      title={props.title}
      aria-label={props.label}
      aria-expanded={props.on ? 'true' : 'false'}
      onClick={() => props.onClick()}
    >
      <Icon icon={props.icon} size={14} />
    </button>
  );
}
