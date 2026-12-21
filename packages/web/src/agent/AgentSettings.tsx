import { For, Show, createSignal, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Segmented, Switch } from '../ui/controls';
import type { AgentAccess, AgentPolicy, AgentStatus } from './host';

const ACCESS: readonly { id: AgentAccess; label: string }[] = [
  { id: 'read', label: 'Read only' },
  { id: 'write', label: 'Read and change' },
];
const TTL: readonly { id: string; label: string }[] = [
  { id: '3600', label: '1 hour' },
  { id: '43200', label: '12 hours' },
  { id: '86400', label: '1 day' },
  { id: '604800', label: '7 days' },
];

/** Saving this ends a running session: the host does it when what agents may do changes. */
const endsSessions = (a: AgentPolicy, b: AgentPolicy) =>
  a.access !== b.access || a.accounts !== b.accounts || (a.presets.claude && !b.presets.claude) || (a.presets.codex && !b.presets.codex);

/**
 * What the agents on this computer may do in the terminal. The rules live in
 * the agent host, not in this browser: they hold for every page and session.
 */
export function AgentSettings(props: { status: AgentStatus; onSave: (policy: AgentPolicy) => Promise<void>; onClose: () => void }) {
  // The host is asked again from time to time: that must not undo an edit.
  const saved = untrack(() => props.status.policy);
  const [draft, setDraft] = createSignal<AgentPolicy>(saved);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const change = (patch: Partial<AgentPolicy>) => setDraft((d) => ({ ...d, ...patch }));
  const ttl = TTL.some((o) => o.id === String(saved.ttl_s)) ? TTL : [{ id: String(saved.ttl_s), label: `${Math.round(saved.ttl_s / 3600)} hours` }, ...TTL];

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await props.onSave(draft());
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      class="absolute inset-0 z-10 flex flex-col bg-terminal-widget text-xs text-terminal-text"
      aria-label="Agent settings"
      data-pm-agent-settings=""
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') props.onClose();
      }}
    >
      <div class="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        <Field title="Agents">
          <div class="space-y-2">
            <For each={props.status.presets} keyed={(p) => p.id}>
              {(p) => (
                <div class="flex items-center justify-between gap-3">
                  <span>
                    {p().label}
                    <Show when={!p().available}>
                      <span class="text-terminal-muted"> (not installed on this computer)</span>
                    </Show>
                  </span>
                  <Switch label={p().label} checked={draft().presets[p().id]} onChange={(on) => change({ presets: { ...draft().presets, [p().id]: on } })} />
                </div>
              )}
            </For>
          </div>
        </Field>
        <Field
          title="In the terminal an agent can"
          hint={
            draft().access === 'write'
              ? 'It arranges dashboards, widgets and groups, and proposes orders. An order is placed only after you confirm it.'
              : 'It sees the screen and market data, and changes nothing.'
          }
        >
          <Segmented label="Access" value={draft().access} options={ACCESS} onChange={(access) => change({ access })} />
        </Field>
        <Field title="Your exchange accounts" hint="Balances, orders and positions of the accounts on this computer, never their keys. What an agent reads goes to its model provider.">
          <div class="flex items-center justify-between gap-3">
            <span>Let agents read them</span>
            <Switch label="Let agents read exchange accounts" checked={draft().accounts} onChange={(accounts) => change({ accounts })} />
          </div>
        </Field>
        <Field title="Access lasts" hint="Counted from the start of a session. After that the agent needs a restart to reach the terminal.">
          <Segmented label="Access lasts" value={String(draft().ttl_s)} options={ttl} onChange={(id) => change({ ttl_s: Number(id) })} />
        </Field>
      </div>
      <div class="shrink-0 space-y-2 border-t border-terminal-border p-3">
        <Show when={error()}>{(e) => <p class="text-red-500" role="alert">{e()}</p>}</Show>
        <Show when={endsSessions(saved, draft())}>
          <p class="text-terminal-muted">Saving ends the running session. The next one continues the conversation.</p>
        </Show>
        <div class="flex justify-end gap-2">
          <button type="button" class="rounded-ui border border-terminal-border px-3 py-1.5 hover:bg-terminal-accent/40" onClick={() => props.onClose()}>
            Cancel
          </button>
          <button type="submit" class="rounded-ui bg-brand px-3 py-1.5 text-brand-ink hover:opacity-90 disabled:opacity-50" disabled={busy()}>
            {busy() ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </form>
  );
}

function Field(props: { title: string; hint?: string; children: JSX.Element }) {
  return (
    <section class="space-y-2">
      <h3 class="text-sm font-medium">{props.title}</h3>
      {props.children}
      <Show when={props.hint}>
        <p class="leading-snug text-terminal-muted">{props.hint}</p>
      </Show>
    </section>
  );
}
