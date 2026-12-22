import { For, Match, Show, Switch, createEffect, createSignal, onSettled } from 'solid-js';
import { KeyRound, LoaderCircle, X } from 'lucide';
import type { Bus } from '../sync/bus';
import type { Notifications } from '../state/notifications';
import { browserLocks } from '../session/lock';
import { deleteOldKeys, importOldAccounts, readOldAccounts, type OldAccount } from '../state/oldKeys';
import { Icon } from '../ui/Icon';
import type { AccountSession, Source } from './ExchangeAccounts';
import { createChange, message } from './accounts/change';
import { FormError, field, quietButton } from './accounts/fields';

const LOCK = 'profitmaker.old-keys';
const count = (n: number) => (n === 1 ? '1 account' : `${n} accounts`);
/** A label of the server inside a sentence: "This server's database" as "this server's database". */
const inSentence = (label: string) => (label.startsWith('This ') ? `this ${label.slice(5)}` : `your ${label}`);

/**
 * Exchange keys an old version left in this browser in clear text: import them
 * into a key source of the server, or delete them. Nothing is deleted before
 * the server has the account.
 */
export default function OldKeysNotice(props: {
  storage: Storage;
  bus: Bus;
  notifications: Notifications;
  /** The sign-in of the page; a local install has none. */
  session?: AccountSession | undefined;
  /** Whose accounts the imported ones become. */
  identity: () => string | null;
}) {
  const [accounts, setAccounts] = createSignal<readonly OldAccount[]>(readOldAccounts(props.storage));
  const [failed, setFailed] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [closed, setClosed] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [sources, setSources] = createSignal<readonly Source[] | null>(null);
  const [unread, setUnread] = createSignal<string | null>(null);
  const [picked, setPicked] = createSignal<string | null>(null);
  const change = createChange();
  const reread = () => void setAccounts(readOldAccounts(props.storage));

  // Another tab imported or deleted them.
  onSettled(() => {
    window.addEventListener('storage', reread);
    return () => window.removeEventListener('storage', reread);
  });

  const signedIn = () => (props.session?.state ?? 'in') === 'in';
  let reads = 0;
  const load = () => {
    const seq = ++reads;
    setUnread(null);
    props.bus.query('accounts.sources', {}).then(
      (r) => void (seq === reads && setSources(r.sources.filter((s) => s.writable))),
      (err: unknown) => void (seq === reads && setUnread(message(err))),
    );
  };
  createEffect(
    () => (signedIn() ? `in|${props.identity() ?? ''}` : null),
    (who) => {
      reads += 1;
      setSources(null);
      if (who) load();
    },
  );

  const place = () => sources()?.find((s) => s.id === picked()) ?? sources()?.[0];
  const open = () => accounts().filter((a) => !a.locked);

  const importAll = () =>
    change.run(async () => {
      const to = place();
      if (!to) return;
      const who = props.identity();
      const work = () =>
        importOldAccounts({
          storage: props.storage,
          create: (input) => props.bus.query('accounts.create', { source: to.id, ...input, read_only: false }),
          current: () => props.identity() === who,
        });
      const locks = browserLocks();
      try {
        const done = await (locks ? locks.request(LOCK, work) : work());
        setFailed(done.failed);
        if (done.imported > 0) {
          props.notifications.add({
            type: 'success',
            title: `${count(done.imported)} imported`,
            message: `The keys are in ${inSentence(to.label)} now and no longer in this browser.`,
          });
        }
      } finally {
        reread();
        void props.bus.reloadAccounts().catch(() => undefined);
      }
    });

  const deleteAll = () => {
    deleteOldKeys(props.storage);
    reread();
  };

  return (
    <Show when={accounts().length > 0 && !closed()}>
      <section
        class="fixed right-4 top-24 z-[5000] w-[min(380px,calc(100vw-2rem))] space-y-3 rounded-ui border border-terminal-border bg-terminal-widget p-4 text-sm text-terminal-text shadow-lg"
        aria-label="Exchange keys left in this browser"
        data-pm-old-keys=""
      >
        <div class="flex items-start gap-2">
          <Icon icon={KeyRound} size={16} class="mt-0.5 shrink-0 text-terminal-muted" />
          <h2 class="flex-1 font-medium">Exchange keys left in this browser</h2>
          <button type="button" class="-mr-1 -mt-1 rounded-ui p-1 text-terminal-muted hover:text-terminal-text" aria-label="Not now" title="Not now" onClick={() => setClosed(true)}>
            <Icon icon={X} size={14} />
          </button>
        </div>
        <p class="text-terminal-muted">An old version of the terminal saved them here unprotected. Anyone who uses this browser can read them.</p>
        <ul class="max-h-48 space-y-1.5 overflow-y-auto">
          <For each={accounts()} keyed={(a) => a.ref}>
            {(a) => (
              <li data-pm-old-account={a().ref}>
                <div class="truncate">
                  {a().exchange || 'Unknown exchange'}
                  <Show when={a().label}>{(label) => <span class="text-terminal-muted"> {label()}</span>}</Show>
                </div>
                <Show when={a().locked}>
                  <p class="text-xs text-terminal-muted">Locked with the master password of the old version. It cannot be imported: add the account by hand.</p>
                </Show>
                <Show when={failed().get(a().ref)}>{(reason) => <p class="text-xs text-terminal-negative">Not imported: {reason()}</p>}</Show>
              </li>
            )}
          </For>
        </ul>
        <Show
          when={!deleting()}
          fallback={
            <div class="space-y-2 border-t border-terminal-border/60 pt-3">
              <p class="text-terminal-muted">Delete the keys of {count(accounts().length)} from this browser? This cannot be undone. The accounts on the exchanges stay.</p>
              <div class="flex items-center gap-2">
                <button type="button" class="rounded-ui bg-terminal-negative/15 px-3 py-1.5 text-terminal-negative hover:bg-terminal-negative/25" onClick={deleteAll}>
                  Delete keys
                </button>
                <button type="button" class={quietButton} onClick={() => setDeleting(false)}>
                  Keep
                </button>
              </div>
            </div>
          }
        >
          <Switch>
            <Match when={open().length === 0 || !signedIn()}>{null}</Match>
            <Match when={unread()}>
              {(reason) => (
                <p class="text-xs text-terminal-negative">
                  They cannot be imported now: {reason()}{' '}
                  <button type="button" class="underline" onClick={load}>
                    Try again
                  </button>
                </p>
              )}
            </Match>
            <Match when={sources()?.length === 0}>
              <p class="text-xs text-terminal-muted">This server does not store exchange keys, so they cannot be imported here.</p>
            </Match>
            <Match when={(sources()?.length ?? 0) > 1}>
              <label class="block space-y-1">
                <span class="text-xs text-terminal-muted">Keep the keys in</span>
                <select class={field} value={place()?.id} disabled={change.busy()} onChange={(e) => setPicked(e.currentTarget.value)} aria-label="Keep the keys in">
                  <For each={sources()!}>{(s) => <option value={s.id}>{s.label}</option>}</For>
                </select>
              </label>
            </Match>
            <Match when={place()}>{(to) => <p class="text-xs text-terminal-muted">Import moves the keys to {inSentence(to().label)}.</p>}</Match>
          </Switch>
          <FormError text={change.error()} />
          <div class="flex items-center gap-2">
            <Show when={open().length > 0}>
              <Show
                when={signedIn()}
                fallback={
                  <button type="button" class="rounded-ui bg-brand px-3 py-1.5 font-medium text-brand-ink hover:opacity-90" onClick={() => props.session?.signIn()}>
                    Sign in to import
                  </button>
                }
              >
                <Show when={place()}>
                  <button
                    type="button"
                    class="flex items-center gap-2 rounded-ui bg-brand px-3 py-1.5 font-medium text-brand-ink hover:opacity-90 disabled:opacity-50"
                    disabled={change.busy()}
                    onClick={() => void importAll()}
                  >
                    <Show when={change.busy()}>
                      <Icon icon={LoaderCircle} size={14} class="animate-spin" />
                    </Show>
                    Import {count(open().length)}
                  </button>
                </Show>
              </Show>
            </Show>
            <button type="button" class={quietButton} disabled={change.busy()} onClick={() => setDeleting(true)}>
              Delete
            </button>
          </div>
        </Show>
      </section>
    </Show>
  );
}
