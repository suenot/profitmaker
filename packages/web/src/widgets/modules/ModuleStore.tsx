import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onSettled } from 'solid-js';
import { Boxes, KeyRound, LoaderCircle, Package, RefreshCw, Search } from 'lucide';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import { request } from '../../server/http';
import { BUILTIN_WIDGETS_OFF, MODULES_OFF } from '../../state/userSettings';
import { Segmented, Switch } from '../../ui/controls';
import { Icon } from '../../ui/Icon';
import { BUILTIN_WIDGETS, servedBy } from '../catalog';
import type { WidgetEnv } from '../env';
import { adminHeaders, getAdminToken, setAdminToken } from './adminToken';

/** An installed module as GET /api/modules lists it. */
export interface InstalledModule {
  id: string;
  npmName: string;
  version: string;
  enabled: boolean;
  dev?: boolean;
  pendingRestart?: boolean;
  error?: string;
  /** Where the archive came from, when it was not npm. */
  sourceUrl?: string;
  manifest: { displayName?: string; description?: string };
}
interface ModulesAnswer {
  modules: InstalledModule[];
  apiVersion?: string;
  viewer?: { canManage?: boolean };
}
interface SearchHit {
  name: string;
  version: string;
  description?: string;
}
interface SearchAnswer {
  results: SearchHit[];
  /** npm did not answer: the results are the modules this terminal knows itself. */
  npmError?: string;
}

const TABS = [
  { id: 'builtin', label: 'Built-in' },
  { id: 'installed', label: 'Installed' },
  { id: 'browse', label: 'Browse' },
] as const;
type Tab = (typeof TABS)[number]['id'];

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const titleOf = (m: InstalledModule) => m.manifest.displayName || m.id;
const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0;
/** The https URL typed in the link field, or null. */
const httpsLink = (text: string): URL | null => {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  return url?.protocol === 'https:' ? url : null;
};
/** A lifecycle answer: uninstall says pendingRestart itself; install, enable and upgrade return the module, which carries a start error or a pending restart. */
interface LifecycleAnswer {
  pendingRestart?: boolean;
  module?: { pendingRestart?: boolean; error?: string };
}

/**
 * Module Store: the built-in widgets a user switches on and off for
 * themselves, the modules installed on the server (shown or hidden for the
 * user; enabled, disabled, upgraded or removed by an operator) and the search
 * to install more: the terminal's own list, npm, or the link of an archive. An operator is a user with the admin role or the
 * server's modules token; installing runs third-party code on the server, so
 * it asks first. Module widgets themselves come to this client with the SDK v2.
 */
export default function ModuleStoreBody(props: WidgetEnv) {
  const s = props.system;
  const [tab, setTab] = createSignal<Tab>('builtin');
  const [list, setList] = createSignal<ModulesAnswer | null>(null);
  const [listError, setListError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [note, setNote] = createSignal<{ ok: boolean; text: string } | null>(null);
  const [reload, setReload] = createSignal(0);
  const [token, setToken] = createSignal(getAdminToken());
  const [tokenOpen, setTokenOpen] = createSignal(false);

  /** Bumped per read: an older read that answers late is dropped. */
  let readGen = 0;
  createEffect(
    () => reload(),
    () => {
      const mine = ++readGen;
      void request<ModulesAnswer>(s.target, 'GET', '/api/modules').then(
        (r) => {
          if (mine !== readGen) return;
          setListError(null);
          setList(r);
        },
        (err: unknown) => mine === readGen && setListError(message(err)),
      );
    },
  );
  const canManage = () => list()?.viewer?.canManage === true || token() !== '';
  const installed = createMemo(() => new Map((list()?.modules ?? []).map((m) => [m.npmName, m])));

  async function lifecycle(label: string, method: 'POST' | 'DELETE', path: string, body?: unknown) {
    setBusy(label);
    setNote(null);
    try {
      const r = await request<LifecycleAnswer | null>(s.target, method, path, body, { secretHeaders: adminHeaders(), timeoutMs: 120_000 });
      // The server keeps a module that failed to start installed, and says why in module.error.
      if (r?.module?.error) setNote({ ok: false, text: `${label}: the module did not start: ${r.module.error}` });
      else setNote({ ok: true, text: `${label}: done${r?.pendingRestart || r?.module?.pendingRestart ? '; the server applies it fully after a restart' : ''}` });
    } catch (err) {
      setNote({ ok: false, text: `${label}: ${message(err)}` });
    } finally {
      setBusy(null);
      setReload((x) => x + 1);
      // The module's widgets come and go with it in this page too.
      void s.modules.reload();
    }
  }

  const toggleList = (key: string, current: readonly string[], id: string, on: boolean) => {
    const next = on ? current.filter((x) => x !== id) : [...new Set([...current, id])];
    s.settings.set(key, next.length > 0 ? next : null);
  };

  return (
    <div class="flex h-full min-h-0 flex-col gap-3 text-xs text-terminal-text" data-pm-module-store="">
      <div class="flex items-center gap-2">
        <div class="flex-1">
          <Segmented label="Module Store" value={tab()} options={TABS} onChange={setTab} />
        </div>
        <button type="button" class="rounded p-1.5 hover:bg-terminal-accent/40" aria-label="Refresh modules" onClick={() => setReload((x) => x + 1)}>
          <Icon icon={RefreshCw} size={14} class="text-terminal-muted" />
        </button>
        <button type="button" class={['rounded p-1.5 hover:bg-terminal-accent/40', token() ? 'text-terminal-positive' : 'text-terminal-muted']} aria-label="Operator token" onClick={() => setTokenOpen((o) => !o)}>
          <Icon icon={KeyRound} size={14} />
        </button>
      </div>
      <Show when={tokenOpen()}>
        <div class="flex items-center gap-2 rounded-md border border-terminal-border p-2" data-pm-module-token="">
          <span class="text-terminal-muted">Operator token</span>
          <input
            type="password"
            aria-label="Operator token"
            class="h-7 flex-1 rounded border border-terminal-border bg-terminal-widget px-2"
            value={token()}
            onChange={(e) => {
              setAdminToken(e.currentTarget.value.trim());
              setToken(getAdminToken());
            }}
          />
        </div>
      </Show>
      <Show when={note()}>{(n) => <p class={n().ok ? 'text-terminal-positive' : 'text-red-500'}>{n().text}</p>}</Show>

      <div class="min-h-0 flex-1 overflow-auto">
        <Show when={tab() === 'builtin'}>
          <BuiltinList features={s.runtime()?.features} off={s.settings.builtinOff()} onToggle={(type, on) => toggleList(BUILTIN_WIDGETS_OFF, s.settings.builtinOff(), type, on)} />
        </Show>
        <Show when={tab() === 'installed'}>
          <Show when={!listError()} fallback={<p class="text-red-500">Could not list the modules: {listError()}</p>}>
            <Show
              when={(list()?.modules.length ?? 0) > 0}
              fallback={
                <div class="flex flex-col items-center py-8 text-terminal-muted">
                  <Icon icon={Boxes} size={32} class="mb-2" />
                  <p class="font-medium text-terminal-text">No modules installed</p>
                  <p>Find modules in the Browse tab.</p>
                </div>
              }
            >
              <For each={list()!.modules}>
                {(m) => {
                  const shown = () => !s.settings.modulesOff().includes(m.id);
                  return (
                    <div class="mb-2 rounded-md border border-terminal-border/60 p-2" data-pm-module={m.id}>
                      <div class="flex items-center gap-2">
                        <Icon icon={Package} size={14} class="text-terminal-muted" />
                        <span class="font-medium">{titleOf(m)}</span>
                        <span class="text-terminal-muted">
                          {m.npmName}@{m.version}
                        </span>
                        <Show when={m.sourceUrl}>
                          {(from) => (
                            <span class="text-terminal-muted" title={from()} data-pm-module-source="">
                              from {httpsLink(from())?.host}
                            </span>
                          )}
                        </Show>
                        <Show when={m.dev}>
                          <span class="rounded bg-terminal-accent/40 px-1">dev</span>
                        </Show>
                        <span class={m.enabled ? 'text-terminal-positive' : 'text-terminal-muted'} data-pm-module-state="">
                          {m.enabled ? 'enabled' : 'disabled'}
                        </span>
                        <Show when={m.pendingRestart}>
                          <span class="text-amber-500">restart pending</span>
                        </Show>
                        <span class="flex-1" />
                        <span class="flex items-center gap-1 text-terminal-muted" title="Show this module's widgets in my terminal">
                          <Switch label={`Show ${titleOf(m)} in my terminal`} checked={shown()} onChange={(on) => toggleList(MODULES_OFF, s.settings.modulesOff(), m.id, on)} />
                          for me
                        </span>
                      </div>
                      <Show when={m.manifest.description}>
                        <p class="mt-1 text-terminal-muted">{m.manifest.description}</p>
                      </Show>
                      <Show when={m.error}>
                        <p class="mt-1 text-red-500">{m.error}</p>
                      </Show>
                      <Show when={!m.error && m.enabled && s.modules.errors()[m.id]}>
                        {(why) => (
                          <p class="mt-1 text-amber-500" data-pm-module-load-error="">
                            Its widgets do not load in this terminal: {why()}
                          </p>
                        )}
                      </Show>
                      <Show when={canManage()}>
                        <div class="mt-2 flex gap-2">
                          <ConfirmButton
                            label={m.enabled ? 'Disable for everyone' : 'Enable for everyone'}
                            question={m.enabled ? `Stop ${titleOf(m)} for every user of this server?` : `Start ${titleOf(m)} for every user of this server? Its code runs on the server.`}
                            danger={m.enabled}
                            disabled={busy() !== null}
                            onConfirm={() => void lifecycle(`${m.enabled ? 'Disable' : 'Enable'} ${titleOf(m)}`, 'POST', `/api/modules/${encodeURIComponent(m.id)}/${m.enabled ? 'disable' : 'enable'}`)}
                          />
                          <ConfirmButton
                            label="Upgrade"
                            question={`Upgrade ${titleOf(m)} to its latest version?`}
                            disabled={busy() !== null}
                            onConfirm={() => void lifecycle(`Upgrade ${titleOf(m)}`, 'POST', `/api/modules/${encodeURIComponent(m.id)}/upgrade`)}
                          />
                          <ConfirmButton label="Uninstall" question={`Remove ${titleOf(m)} from the server?`} danger disabled={busy() !== null} onConfirm={() => void lifecycle(`Uninstall ${titleOf(m)}`, 'DELETE', `/api/modules/${encodeURIComponent(m.id)}`)} />
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </Show>
          </Show>
        </Show>
        <Show when={tab() === 'browse'}>
          <Browse
            target={s.target}
            installed={installed()}
            canManage={canManage()}
            busy={busy()}
            onInstall={(hit, label) => void lifecycle(`${label} ${hit.name}`, 'POST', '/api/modules/install', { name: hit.name, version: hit.version })}
            onInstallLink={(url) => void lifecycle('Install from link', 'POST', '/api/modules/install', { url })}
          />
        </Show>
      </div>
    </div>
  );
}

function BuiltinList(props: { features: RuntimeInfo['features'] | undefined; off: readonly string[]; onToggle: (type: string, on: boolean) => void }) {
  const dev = import.meta.env.DEV;
  const items = createMemo(() => BUILTIN_WIDGETS.filter((w) => !w.hiddenFromStore && (dev || !w.dev) && servedBy(w, props.features)));
  return (
    <div>
      <p class="mb-2 text-terminal-muted">Built-in widgets ship with the terminal. Switching one off hides it from your add menu; widgets already on a dashboard stay.</p>
      <For each={items()}>
        {(w) => (
          <div class="flex items-center gap-2 border-b border-terminal-border/30 py-1.5" data-pm-builtin={w.type}>
            <Icon icon={w.icon} size={14} class="text-terminal-muted" />
            <div class="min-w-0 flex-1">
              <div class="font-medium">{w.title}</div>
              <div class="truncate text-terminal-muted">{w.description}</div>
            </div>
            <Show when={!w.locked} fallback={<span class="text-terminal-muted">always on</span>}>
              <Switch label={`Show ${w.title}`} checked={!props.off.includes(w.type)} onChange={(on) => props.onToggle(w.type, on)} />
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

function Browse(props: {
  target: WidgetEnv['system']['target'];
  installed: ReadonlyMap<string, InstalledModule>;
  canManage: boolean;
  busy: string | null;
  onInstall: (hit: SearchHit, label: 'Install' | 'Upgrade') => void;
  onInstallLink: (url: string) => void;
}) {
  const [query, setQuery] = createSignal('');
  const [link, setLink] = createSignal('');
  const linkId = createUniqueId();
  const [answer, setAnswer] = createSignal<SearchAnswer | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  /** Bumped per search: an older one that answers late is dropped. */
  let searchGen = 0;
  const search = async () => {
    const mine = ++searchGen;
    setLoading(true);
    setError(null);
    try {
      const r = await request<SearchAnswer>(props.target, 'GET', '/api/modules/search', undefined, { query: { q: query().trim() } });
      if (mine === searchGen) setAnswer(r);
    } catch (err) {
      if (mine === searchGen) setError(message(err));
    } finally {
      if (mine === searchGen) setLoading(false);
    }
  };
  onSettled(() => void search());
  return (
    <div>
      <form
        class="mb-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label class="relative flex-1">
          <span class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2">
            <Icon icon={loading() ? LoaderCircle : Search} size={14} class={loading() ? 'animate-spin text-terminal-muted' : 'text-terminal-muted'} />
          </span>
          <input aria-label="Search modules" class="h-8 w-full rounded-md border border-terminal-border bg-terminal-accent/30 pl-7 pr-2" placeholder="Search modules..." value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
        </label>
        <button type="submit" class="rounded border border-terminal-border px-3 hover:bg-terminal-accent/40">
          Search
        </button>
      </form>
      <p class="mb-2 text-terminal-muted">Installing a module runs its code on the server. The list has the terminal's own modules and npm packages with the profitmaker-module keyword.</p>
      <Show when={error()}>
        <p class="text-red-500">Search failed: {error()}</p>
      </Show>
      <Show when={answer()?.npmError}>
        {(why) => <p class="mb-2 text-amber-500">npm is not available, so only the terminal's own modules are listed: {why()}</p>}
      </Show>
      <Show when={answer()?.results.length === 0}>
        <p class="text-terminal-muted">No modules found</p>
      </Show>
      <For each={answer()?.results ?? []}>
        {(hit) => {
          const have = () => props.installed.get(hit.name);
          const upgrades = () => props.canManage && have() !== undefined && !have()!.dev && newer(hit.version, have()!.version);
          return (
            <div class="mb-2 flex items-center gap-2 rounded-md border border-terminal-border/60 p-2" data-pm-module-hit={hit.name}>
              <div class="min-w-0 flex-1">
                <div class="font-medium">
                  {hit.name} <span class="text-terminal-muted">{hit.version}</span>
                </div>
                <div class="truncate text-terminal-muted">{hit.description}</div>
              </div>
              <Show
                when={!have()}
                fallback={
                  <>
                    <span class="text-terminal-muted">{have()!.version === hit.version ? 'installed' : `installed ${have()!.version}`}</span>
                    <Show when={upgrades()}>
                      <ConfirmButton
                        label="Upgrade"
                        question={`Upgrade ${hit.name} to ${hit.version}? It runs third-party code on the server.`}
                        disabled={props.busy !== null}
                        onConfirm={() => props.onInstall(hit, 'Upgrade')}
                      />
                    </Show>
                  </>
                }
              >
                <Show when={props.canManage} fallback={<span class="text-terminal-muted">an operator installs</span>}>
                  <ConfirmButton
                    label="Install"
                    question={`Install ${hit.name}@${hit.version}? It runs third-party code on the server.`}
                    disabled={props.busy !== null}
                    onConfirm={() => props.onInstall(hit, 'Install')}
                  />
                </Show>
              </Show>
            </div>
          );
        }}
      </For>
      <Show when={props.canManage}>
        <div class="mt-4 border-t border-terminal-border/60 pt-3" data-pm-module-link="">
          <label class="mb-1 block text-terminal-muted" for={linkId}>
            Not in the list? Paste the https link of a module archive (.tgz).
          </label>
          <div class="flex flex-wrap items-center gap-2">
            <input
              id={linkId}
              type="url"
              class="h-8 min-w-0 flex-1 basis-48 rounded-md border border-terminal-border bg-terminal-accent/30 px-2"
              placeholder="https://…/module-1.0.0.tgz"
              value={link()}
              onInput={(e) => setLink(e.currentTarget.value)}
            />
            <ConfirmButton
              label="Install from link"
              question={`Install the module from ${httpsLink(link())?.host}? It runs third-party code on the server.`}
              disabled={props.busy !== null || httpsLink(link()) === null}
              onConfirm={() => props.onInstallLink(link().trim())}
            />
          </div>
        </div>
      </Show>
    </div>
  );
}

function ConfirmButton(props: { label: string; question: string; disabled: boolean; danger?: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = createSignal(false);
  return (
    <Show
      when={asking()}
      fallback={
        <button type="button" class="rounded border border-terminal-border px-2 py-0.5 hover:bg-terminal-accent/40 disabled:opacity-50" disabled={props.disabled} onClick={() => setAsking(true)}>
          {props.label}
        </button>
      }
    >
      <span class="flex items-center gap-2">
        <span>{props.question}</span>
        <button type="button" class="rounded px-2 py-0.5 hover:bg-terminal-accent/40" onClick={() => setAsking(false)}>
          Cancel
        </button>
        <button
          type="button"
          class={['rounded px-2 py-0.5 disabled:opacity-50', props.danger ? 'bg-terminal-negative/20 text-terminal-negative' : 'bg-brand text-brand-ink']}
          disabled={props.disabled}
          onClick={() => {
            if (props.disabled) return;
            setAsking(false);
            props.onConfirm();
          }}
        >
          {props.label}
        </button>
      </span>
    </Show>
  );
}
