import { For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import { APP_VERSION } from '../lib/version';
import type { Stream } from '../server/stream';
import type { Sessions } from '../session/sessions';
import type { Sso } from '../session/sso';
import type { AppState } from '../state';
import type { Bus } from '../sync/bus';
import type { DataClient, MarketHandle } from '../data/client';
import type { Groups } from '../state/groups';

/**
 * Preview page of the Solid client while Phase 2 builds its core: tabs and
 * widget frames from the saved state, the version and the server it talks
 * to. The terminal shell replaces it in 3.23.0; widgets come in Phase 4.
 */

export type RuntimeStatus =
  | { state: 'checking' }
  | { state: 'ready'; info: RuntimeInfo; reload: boolean }
  | { state: 'unreachable'; message: string };

export interface AppProps {
  app: AppState;
  runtime: RuntimeStatus;
  serverUrl: string;
  stream: Stream;
  sso: Sso;
  sessions: Sessions;
  bus: Bus;
  data: DataClient;
}

export function App(props: AppProps) {
  const workspace = () => props.app.stores.workspace;
  const active = () => workspace().active();

  return (
    <div class="flex h-full flex-col">
      <header class="flex h-10 shrink-0 items-center gap-1 border-b border-terminal-border px-2" role="tablist">
        <For each={workspace().state.dashboards}>
          {(d) => (
            <button
              type="button"
              role="tab"
              aria-selected={d.id === workspace().state.active_dashboard_id ? 'true' : 'false'}
              class="rounded px-3 py-1 text-sm text-terminal-muted hover:text-terminal-text aria-selected:bg-terminal-accent aria-selected:text-terminal-text"
              onClick={() => props.bus.dashboards.setActive(d.id)}
            >
              {d.title}
            </button>
          )}
        </For>
        <Account sso={props.sso} sessions={props.sessions} />
      </header>

      <main data-pm-workspace="" class="relative flex-1 overflow-hidden">
        <Show
          when={active()}
          fallback={<p class="p-6 text-sm text-terminal-muted">No saved dashboards in this browser yet.</p>}
        >
          {(dashboard) => (
            <For each={dashboard().widgets.filter((w) => w.is_visible)}>
              {(w) => (
                <section
                  class="absolute flex flex-col overflow-hidden rounded-md border border-terminal-border bg-terminal-widget"
                  style={{
                    left: `${w.position.x}px`,
                    top: `${w.position.y}px`,
                    width: `${w.position.width}px`,
                    height: `${w.position.height}px`,
                    'z-index': w.position.z_index ?? 1,
                  }}
                  data-widget-type={w.type}
                >
                  <h2 class="border-b border-terminal-border px-3 py-1.5 text-xs font-medium">{w.user_title ?? w.default_title}</h2>
                  <p class="m-auto text-xs text-terminal-muted">{w.type}</p>
                </section>
              )}
            </For>
          )}
        </Show>
      </main>

      <footer class="flex h-7 shrink-0 items-center gap-3 border-t border-terminal-border px-3 text-xs text-terminal-muted">
        <span data-testid="app-version">Profitmaker {APP_VERSION}</span>
        <span aria-hidden="true">·</span>
        <ServerStatus runtime={props.runtime} serverUrl={props.serverUrl} />
        <span aria-hidden="true">·</span>
        <span data-testid="stream-status">{streamText(props.stream)}</span>
        <span aria-hidden="true">·</span>
        <LiveTicker data={props.data} groups={props.app.stores.groups} />
        <span class="ml-auto">{props.app.host.backend.kind === 'indexeddb' ? 'Saved in this browser' : 'Not saved: browser storage is off'}</span>
      </footer>

      <Show when={props.runtime.state === 'ready' && props.runtime.reload}>
        <ReloadDialog />
      </Show>
    </div>
  );
}

/** A native modal: focus moves in and stays, the page behind is inert. */
function ReloadDialog() {
  let dialog: HTMLDialogElement | undefined;
  onSettled(() => {
    if (dialog && !dialog.open) dialog.showModal?.();
  });
  return (
    <dialog
      ref={(el) => (dialog = el)}
      aria-labelledby="reload-title"
      class="m-auto max-w-sm rounded-lg border border-terminal-border bg-terminal-widget p-5 text-sm text-terminal-text backdrop:bg-black/70"
      onCancel={(e) => e.preventDefault()}
    >
      <p id="reload-title" class="mb-4">
        The server was updated. Reload the page to keep working.
      </p>
      <button type="button" autofocus class="rounded bg-terminal-accent px-3 py-1.5" onClick={() => location.reload()}>
        Reload
      </button>
    </dialog>
  );
}

/** The last price of the selected group's instrument, live from the data client. */
function LiveTicker(props: { data: DataClient; groups: Groups }) {
  const instrument = createMemo(() => {
    const g = props.groups.get(props.groups.state.selected_group_id);
    return g?.exchange && g.trading_pair ? `${g.exchange}|${g.market ?? 'spot'}|${g.trading_pair}` : '';
  });
  const [handle, setHandle] = createSignal<MarketHandle | null>(null);
  createEffect(instrument, (key) => {
    if (!key) {
      setHandle(null);
      return;
    }
    const [exchange, market, symbol] = key.split('|') as [string, 'spot' | 'margin' | 'futures', string];
    const h = props.data.market({ exchange, market, symbol, type: 'ticker' });
    setHandle(h);
    return () => h.release();
  });
  return (
    <Show when={handle()}>
      {(h) => (
        <span data-testid="live-ticker">
          {instrument().split('|')[2]} {h().ticker()?.last ?? '…'}
          {h().isFallback() ? ' (REST)' : ''}
        </span>
      )}
    </Show>
  );
}

function streamText(stream: Stream): string {
  if (stream.ready()) return 'Live';
  const s = stream.state();
  if (s === 'open') return 'Live, not signed in';
  if (s === 'connecting') return 'Connecting the stream';
  if (s === 'closed') return stream.failures() > 0 ? `Stream down, retry ${stream.failures()}` : 'Stream closed';
  return 'Stream off';
}

function Account(props: { sso: Sso; sessions: Sessions }) {
  return (
    <div class="ml-auto flex items-center gap-2 text-xs text-terminal-muted">
      <Show
        when={props.sessions.user()}
        fallback={
          <button type="button" class="rounded px-2 py-1 hover:text-terminal-text" onClick={() => props.sso.login()}>
            Sign in
          </button>
        }
      >
        {(user) => (
          <>
            <span data-testid="signed-in-user">{user().email || user().username || user().userId}</span>
            <button type="button" class="rounded px-2 py-1 hover:text-terminal-text" onClick={() => void props.sso.logout()}>
              Sign out
            </button>
          </>
        )}
      </Show>
    </div>
  );
}

function ServerStatus(props: { runtime: RuntimeStatus; serverUrl: string }) {
  const text = () => {
    const r = props.runtime;
    if (r.state === 'checking') return `Connecting to ${props.serverUrl}`;
    if (r.state === 'unreachable') return `Server unreachable: ${r.message}`;
    return `Server ${r.info.version}, ${r.info.mode}${r.info.demo ? ', demo data' : ''}`;
  };
  return <span data-testid="server-status">{text()}</span>;
}
