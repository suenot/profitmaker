import { createEffect, createMemo, Loading, Show, createSignal, lazy, onCleanup, onSettled } from 'solid-js';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import type { DataClient } from '../data/client';
import { APP_VERSION } from '../lib/version';
import { createPortfolio } from '../portfolio/service';
import { needsReload, needsSignIn } from '../server/runtime';
import type { Stream } from '../server/stream';
import type { Sessions } from '../session/sessions';
import type { Sso } from '../session/sso';
import { createAppearance, TERMINAL_THEMES } from '../shell/appearanceState';
import { BackendGate } from '../shell/BackendGate';
import { BalanceFooter } from '../shell/BalanceFooter';
import type { AccountSession } from '../shell/ExchangeAccounts';
import { createServerHealth } from '../shell/health';
import { CookieNotice, RightClickHint } from '../shell/hints';
import { NotificationToasts } from '../shell/Notifications';

// Panels load on first open: they carry the dialog library (Kobalte).
const AppearanceSettings = lazy(() => import('../shell/AppearanceSettings'));
const NotificationHistory = lazy(() => import('../shell/NotificationHistory'));
const ExchangeAccounts = lazy(() => import('../shell/ExchangeAccounts'));
import { TabNavigation } from '../shell/TabNavigation';
import { Terminal } from '../shell/Terminal';
import type { AppState } from '../state';
import type { Bus } from '../sync/bus';
import { themeLook } from '../widgets/look';
import { createModuleHost } from '../modules/host';
import { OrderProposals } from '../shell/OrderProposals';
import { KIND_LABEL } from '../trading/conditionals';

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
  const [accountsOpen, setAccountsOpen] = createSignal(false);
  const [accountsUsed, setAccountsUsed] = createSignal(false);
  const openAccounts = () => {
    setAccountsUsed(true);
    setAccountsOpen(true);
  };
  // Where exchange accounts can be managed: this computer's keychain, or the MarketMaker account behind a sign-in.
  const accountsManageable = () => runtime()?.features.keychain === true || (needsSignIn(runtime()) && props.sessions.active() !== null);
  const accountSession = createMemo((): AccountSession | undefined => {
    if (!needsSignIn(runtime())) return undefined;
    if (props.sessions.user()) return { state: 'in', signIn: () => props.sso.login() };
    return props.sessions.active() ? { state: 'expired', signIn: () => props.sso.addLogin() } : { state: 'out', signIn: () => props.sso.login() };
  });
  // A conditional order the server fired (take profit, stop loss, trailing stop, stop): a toast and the history.
  onCleanup(
    props.bus.onConditional((o) => {
      const what = `${KIND_LABEL[o.kind]}: ${o.side} ${o.amount} ${o.symbol}`;
      if (o.status === 'placed') stores.notifications.add({ type: 'success', title: `${KIND_LABEL[o.kind]} fired`, message: `${what} on ${o.exchange}, order ${o.order_id ?? '—'}` });
      else if (o.status === 'failed') stores.notifications.add({ type: 'error', title: `${KIND_LABEL[o.kind]} failed`, message: `${what}: ${o.message ?? 'the exchange refused it'}`, persistent: true });
    }),
  );
  // Off-lists of the Module Store: the stream names the user; before that the
  // saved copy counts when this browser has the identity that saved it.
  const owner = () => props.stream.userId() ?? stores.userSettings.ownerAtStart(props.identity());
  const offWidgets = () => stores.userSettings.builtinOff(owner());
  // The user's portfolio across exchange accounts: the Balance widget and the footer share it.
  const portfolio = createPortfolio({ bus: props.bus, owner: props.identity, signedIn: () => props.sessions.user() !== null || !needsSignIn(runtime()) });
  // Server modules (SDK 2): loaded once the user is known, again when the user hides or shows one.
  const modulesOff = () => stores.userSettings.modulesOff(owner());
  const moduleHost = createModuleHost({ target: { baseUrl: () => stores.connection.serverUrl(), token: props.token }, hidden: modulesOff });
  createEffect(
    () => {
      // Only once this user's settings are in: before that, modulesOff() may be another user's or empty.
      const user = props.stream.userId();
      return user && stores.userSettings.state.owner === user ? `${user}|${stores.connection.serverUrl()}|${modulesOff().join(',')}` : null;
    },
    (key) => {
      if (key) void moduleHost.reload();
    },
  );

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
          portfolio={portfolio}
          deals={stores.deals}
          system={{
            connection: stores.connection,
            stream: props.stream,
            runtime,
            target: { baseUrl: () => stores.connection.serverUrl(), token: props.token },
            settings: { builtinOff: offWidgets, modulesOff, set: (key, value) => void props.bus.settings.set(key, value) },
            modules: moduleHost,
            accounts: { manageable: accountsManageable, open: openAccounts },
          }}
          look={() => themeLook(TERMINAL_THEMES.find((t) => t.id === appearance.active().id))}
          header={
            <TabNavigation
              workspace={stores.workspace}
              bus={props.bus}
              notifications={stores.notifications}
              appearance={appearance}
              sso={props.sso}
              sessions={props.sessions}
              ssoEnabled={() => needsSignIn(runtime())}
              accounts={accountsManageable}
              onOpenAccounts={openAccounts}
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
        {/* A local install has no site whose visits are counted. */}
        <Show when={runtime()?.mode !== 'local'}>
          <CookieNotice prefs={stores.prefs} />
        </Show>
        {/* The bottom-left corner: the balance footer and the version of the client and the server. */}
        <div class="fixed bottom-2 left-2 z-[4000] flex items-center gap-2" data-pm-differs="balance-footer">
          <BalanceFooter portfolio={portfolio} />
          <div class="pointer-events-none text-[10px] text-terminal-muted/60" data-testid="app-version">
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
      <Show when={accountsUsed()}>
        <Loading>
          <ExchangeAccounts
            open={accountsOpen()}
            onOpenChange={setAccountsOpen}
            bus={props.bus}
            identity={props.identity}
            session={accountSession()}
            tz={stores.prefs.state.tz}
            onNewKeys={() => void portfolio.refresh(0)}
          />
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
      <OrderProposals bus={props.bus} />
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
