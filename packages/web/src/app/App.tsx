import { Loading, Show, createSignal, lazy, onSettled } from 'solid-js';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import type { DataClient } from '../data/client';
import { APP_VERSION } from '../lib/version';
import { needsReload } from '../server/runtime';
import type { Stream } from '../server/stream';
import type { Sessions } from '../session/sessions';
import type { Sso } from '../session/sso';
import { createAppearance, TERMINAL_THEMES } from '../shell/appearanceState';
import { BackendGate } from '../shell/BackendGate';
import { createServerHealth } from '../shell/health';
import { CookieNotice, RightClickHint } from '../shell/hints';
import { NotificationToasts } from '../shell/Notifications';

// Panels load on first open: they carry the dialog library (Kobalte).
const AppearanceSettings = lazy(() => import('../shell/AppearanceSettings'));
const NotificationHistory = lazy(() => import('../shell/NotificationHistory'));
import { TabNavigation } from '../shell/TabNavigation';
import { Terminal } from '../shell/Terminal';
import type { AppState } from '../state';
import type { Bus } from '../sync/bus';
import { themeLook } from '../widgets/look';

export interface AppProps {
  app: AppState;
  stream: Stream;
  sso: Sso;
  sessions: Sessions;
  bus: Bus;
  data: DataClient;
  token: () => string | undefined;
  /** The local identity: "sso:<session id>", "token" or null. */
  identity: () => string | null;
}

/** The terminal shell: gate, tabs, work area, status bar, panels and toasts. */
export function App(props: AppProps) {
  const { stores } = props.app;
  const appearance = createAppearance(stores.prefs);
  const health = createServerHealth(() => stores.connection.serverUrl());
  const [runtime, setRuntime] = createSignal<RuntimeInfo | null>(null);
  const [notificationsOpen, setNotificationsOpen] = createSignal(false);
  const [appearanceOpen, setAppearanceOpen] = createSignal(false);
  // A panel stays mounted after its first open, so it can animate closed.
  const [appearanceUsed, setAppearanceUsed] = createSignal(false);
  const [historyUsed, setHistoryUsed] = createSignal(false);
  // Off-lists of the Module Store: the stream names the user; before that the
  // saved copy counts when this browser has the identity that saved it.
  const owner = () => props.stream.userId() ?? stores.userSettings.ownerAtStart(props.identity());
  const offWidgets = () => stores.userSettings.builtinOff(owner());

  return (
    <>
      <BackendGate connection={stores.connection} token={props.token} hasSso={() => props.sessions.user() !== null} onRuntime={setRuntime} onServerChange={() => props.stream.retarget()}>
        <Terminal
          workspace={stores.workspace}
          groups={stores.groups}
          bus={props.bus}
          prefs={stores.prefs}
          health={health}
          offWidgets={offWidgets}
          data={props.data}
          hotkeys={stores.hotkeys}
          notifications={stores.notifications}
          look={() => themeLook(TERMINAL_THEMES.find((t) => t.id === appearance.active().id))}
          header={
            <TabNavigation
              workspace={stores.workspace}
              bus={props.bus}
              notifications={stores.notifications}
              appearance={appearance}
              sso={props.sso}
              sessions={props.sessions}
              onOpenNotifications={() => {
                setHistoryUsed(true);
                setNotificationsOpen(true);
              }}
              onOpenAppearance={() => {
                setAppearanceUsed(true);
                setAppearanceOpen(true);
              }}
            />
          }
        />
        <RightClickHint prefs={stores.prefs} />
        <CookieNotice prefs={stores.prefs} />
        {/* The balance footer's corner: the footer comes with the account widgets (Phase 4); until then it shows the version. */}
        <div class="pointer-events-none fixed bottom-0 left-0 z-[4000] h-10 w-80" data-pm-pending="port">
          <div class="absolute bottom-2 left-2 text-[10px] text-terminal-muted/60" data-testid="app-version">
            Profitmaker {APP_VERSION}
            <Show when={runtime()}>{(r) => <> · server {r().version}{r().demo ? ' · demo' : ''}</>}</Show>
          </div>
        </div>
      </BackendGate>
      <NotificationToasts notifications={stores.notifications} theme={appearance.active().mode} />
      <Show when={appearanceUsed()}>
        <Loading>
          <AppearanceSettings open={appearanceOpen()} onOpenChange={setAppearanceOpen} state={appearance} />
        </Loading>
      </Show>
      <Show when={historyUsed()}>
        <Loading>
          <NotificationHistory open={notificationsOpen()} onOpenChange={setNotificationsOpen} notifications={stores.notifications} tz={stores.prefs.state.tz} />
        </Loading>
      </Show>
      <Show when={runtime() !== null && needsReload(runtime()!)}>
        <ReloadDialog />
      </Show>
    </>
  );
}

/** The server moved to another contract major: a native modal asks for a reload. */
function ReloadDialog() {
  let dialog: HTMLDialogElement | undefined;
  onSettled(() => {
    if (dialog && !dialog.open) dialog.showModal?.();
  });
  return (
    <dialog
      ref={(el) => (dialog = el)}
      aria-labelledby="reload-title"
      class="m-auto max-w-sm rounded-window border border-terminal-border bg-terminal-widget p-5 text-sm text-terminal-text backdrop:bg-black/70"
      onCancel={(e) => e.preventDefault()}
    >
      <p id="reload-title" class="mb-4">
        The server was updated. Reload the page to keep working.
      </p>
      <button type="button" autofocus class="rounded-ui bg-brand px-3 py-1.5 text-brand-ink" onClick={() => location.reload()}>
        Reload
      </button>
    </dialog>
  );
}
