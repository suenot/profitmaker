import { For, Show, createSignal, onSettled } from 'solid-js';
import type { AccountGrant, ExchangeAccount } from '@profitmaker/types/contract';
import type { Bus } from '../../sync/bus';
import { Segmented } from '../../ui/controls';
import { createChange, message } from './change';
import { Field, FormError, KeyFields, SubmitButton, createKeyInputs, field, quietButton } from './fields';

type Level = AccountGrant['access_level'];
const LEVELS: readonly { id: Level; label: string }[] = [
  { id: 'read', label: 'Can read' },
  { id: 'trade', label: 'Can trade' },
];

/**
 * Who else can use an account. A person with read access sees it through a
 * separate read-only key the owner keeps next to the main one: the accounts
 * service never gives the main key out for reading. Without that key the
 * share would show them nothing, so the form asks for it first.
 */
export function ShareAccount(props: { bus: Bus; account: ExchangeAccount; onClose: () => void; onChanged: (account: ExchangeAccount) => void; onSignedOut: () => void }) {
  const [grants, setGrants] = createSignal<readonly AccountGrant[] | null>(null);
  const [unread, setUnread] = createSignal<string | null>(null);
  const [email, setEmail] = createSignal('');
  const [wanted, setWanted] = createSignal<Level>('read');
  const [replacing, setReplacing] = createSignal(false);
  const change = createChange(() => props.onSignedOut());
  const inputs = createKeyInputs();
  // A read-only account gives nobody more than reading.
  const level = (): Level => (props.account.read_only ? 'read' : wanted());
  const levelOf = (g: AccountGrant): Level => (props.account.read_only ? 'read' : g.access_level);
  const lacksKey = () => !props.account.has_read_key && (level() === 'read' || (grants() ?? []).some((g) => levelOf(g) === 'read'));

  const load = () => {
    setUnread(null);
    props.bus.query('accounts.grants', { account_id: props.account.id }).then(
      (r) => setGrants(r.grants),
      (err: unknown) => {
        if ((err as { code?: unknown }).code === 'UNAUTHORIZED') props.onSignedOut();
        setUnread(message(err));
      },
    );
  };
  onSettled(load);

  async function saveReadKey(): Promise<void> {
    const keys = inputs.read();
    if (typeof keys === 'string') throw new Error(keys);
    const { account, onChanged } = props;
    const saved = await props.bus.query('accounts.update', { account_id: account.id, read_key: keys });
    inputs.clear();
    setReplacing(false);
    onChanged({ ...account, has_read_key: true, ...saved });
  }

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const [to, access] = [email().trim(), level()];
    if (!/^\S+@\S+\.\S+$/.test(to)) return change.fail('Enter the email the other person signs in with.');
    if (access === 'read' && !props.account.has_read_key && inputs.empty()) {
      return change.fail('Add a read-only key first: people with read access see the account through it.');
    }
    void change.run(async () => {
      if (!inputs.empty()) await saveReadKey();
      const { grant } = await props.bus.query('accounts.share', { account_id: props.account.id, email: to, access_level: access });
      setGrants((list) => [...(list ?? []).filter((g) => g.id !== grant.id), { ...grant, email: grant.email ?? to }]);
      setEmail('');
    });
  };
  const end = (g: AccountGrant) =>
    void change.run(async () => {
      await props.bus.query('accounts.revoke', { account_id: props.account.id, grant_id: g.id });
      setGrants((list) => (list ?? []).filter((x) => x.id !== g.id));
    });

  return (
    <form class="space-y-3 border-t border-terminal-border/60 pt-2" onSubmit={submit} onInput={change.clear} autocomplete="off" data-pm-share-account="">
      <Show
        when={!unread()}
        fallback={
          <p class="text-xs text-terminal-negative">
            Who has access could not be read: {unread()}{' '}
            <button type="button" class="underline" onClick={load}>
              Try again
            </button>
          </p>
        }
      >
        <Show when={grants()} fallback={<p class="text-xs text-terminal-muted">Reading who has access…</p>}>
          {(list) => (
            <Show when={list().length > 0} fallback={<p class="text-xs text-terminal-muted">Nobody else has access.</p>}>
              <ul class="space-y-1">
                <For each={list()}>
                  {(g) => (
                    <li class="flex items-center gap-2 text-xs" data-pm-grant={g.id}>
                      <span class="min-w-0 flex-1 truncate text-terminal-text" title={g.email ?? undefined}>
                        {g.email ?? 'A user without an email'}
                      </span>
                      <span class="shrink-0 text-terminal-muted">{levelOf(g) === 'trade' ? 'can trade' : 'can read'}</span>
                      <button type="button" class={`${quietButton} shrink-0 hover:text-terminal-negative`} disabled={change.busy()} aria-label={`End access for ${g.email ?? 'this user'}`} onClick={() => end(g)}>
                        End access
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </Show>

      <div class="space-y-2">
        <Field label="Share with">
          <input class={field} type="email" value={email()} placeholder="name@example.com" onInput={(e) => setEmail(e.currentTarget.value)} aria-label="Email to share with" />
        </Field>
        <Show when={!props.account.read_only} fallback={<p class="text-xs text-terminal-muted">This account is read only, so other people can only read it.</p>}>
          <Segmented label="Access" value={wanted()} options={LEVELS} onChange={setWanted} />
        </Show>
      </div>

      <Show
        when={lacksKey() || replacing()}
        fallback={
          <Show when={props.account.has_read_key}>
            <p class="text-xs text-terminal-muted">
              A read-only key for sharing is saved.{' '}
              <button type="button" class="underline hover:text-terminal-text" onClick={() => setReplacing(true)}>
                Replace it
              </button>
            </p>
          </Show>
        }
      >
        <div class="space-y-2 rounded-ui bg-terminal-accent/20 p-2" data-pm-read-key="">
          <p class="text-xs text-terminal-muted">
            {props.account.read_only
              ? 'People you share with read through a separate key. The key of this account will do if it can only read: enter it once more.'
              : 'People with read access use a separate read-only key, never your main one. Create it on the exchange without trading and withdrawal rights.'}
          </p>
          <KeyFields inputs={inputs} exchange={props.account.exchange} prefix="Read-only" />
          <button type="button" class={`${quietButton} border border-terminal-border`} disabled={change.busy()} onClick={() => void change.run(saveReadKey)}>
            Save the key only
          </button>
        </div>
      </Show>

      <FormError text={change.error()} />
      <div class="flex items-center gap-2">
        <SubmitButton busy={change.busy()}>Share account</SubmitButton>
        <button type="button" class={quietButton} onClick={() => props.onClose()}>
          Close
        </button>
      </div>
    </form>
  );
}
