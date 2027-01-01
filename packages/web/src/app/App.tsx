import { createEffect, createMemo, Errored, Loading, Show, createSignal, lazy, onCleanup, onSettled } from 'solid-js';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import type { DataClient } from '../data/client';
import { APP_VERSION } from '../lib/version';
import { refreshRecovered } from '../account/recovered';
import { createPortfolio } from '../portfolio/service';
import { needsSignIn, reloadReason } from '../server/runtime';
import type { Stream } from '../server/stream';
import type { EmailSession } from '../session/email';
import type { Sessions } from '../session/sessions';
import type { Renewal } from '../session/renew';
import { noticeSignInEnd } from '../session/signInNotice';
import type { Sso } from '../session/sso';
import { createAppearance, TERMINAL_THEMES } from '../shell/appearanceState';
import { BackendGate } from '../shell/BackendGate';
import { BalanceFooter } from '../shell/BalanceFooter';
import type { AccountSession } from '../shell/ExchangeAccounts';
import type { EmailSignIn } from '../shell/EmailSignIn';
import { createServerHealth } from '../shell/health';
import { CookieNotice, RightClickHint } from '../shell/hints';
import { NotificationToasts } from '../shell/Notifications';

// Panels load on first open: they carry the dialog library (Kobalte).
const AppearanceSettings = lazy(() => import('../shell/AppearanceSettings'));
const NotificationHistory = lazy(() => import('../shell/NotificationHistory'));
const ExchangeAccounts = lazy(() => import('../shell/ExchangeAccounts'));
const OldKeysNotice = lazy(() => import('../shell/OldKeysNotice'));
const AgentColumn = lazy(() => import('../agent/AgentColumn'));
import { TabNavigation } from '../shell/TabNavigation';
import { isToggleChord } from '../agent/keys';
import { LoadFailed, Terminal } from '../shell/Terminal';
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
  email: EmailSession;
  renewal: Renewal;
  bus: Bus;
  data: DataClient;
  token: () => string | undefined;
  /** The local identity: "sso:<session id>", "email:<user id>", "page", "token" or null. */
  identity: () => string | null;
}

/** The terminal shell: gate, tabs, work area, status bar, panels and toasts. */
export function App(props: AppProps) {
  const { stores } = props.app;
  const appearance = createAppearance(stores.prefs);
  const health = createServerHealth(() => stores.connection.serverUrl());
  const [runtime, setRuntime] = createSignal<RuntimeInfo | null>(null);
  const mustReload = () => (runtime() === null ? null : reloadReason(runtime()!, stores.connection.serverUrl()));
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
  // A self-hosted server signs people in itself too (#190): with an email and a password, next to MarketMaker.
  const [signInOpen, setSignInOpen] = createSignal(false);
  const emailSignIn: EmailSignIn = {
    session: props.email,
    offered: () => runtime()?.features.email_sign_in === true,
    signUp: () => runtime()?.features.email_sign_up === true,
    open: signInOpen,
    setOpen: setSignInOpen,
  };
  const signedIn = () => props.sessions.user() !== null || props.email.user() !== null;
  // Where exchange accounts can be managed: this computer's keychain, or an account behind a sign-in (an expired one too: the panel asks to sign in again).
  const identitySaved = () => needsSignIn(runtime()) && (props.sessions.active() !== null || props.email.state() !== 'none');
  const accountsManageable = () => runtime()?.features.keychain === true || identitySaved();
  const accountSession = createMemo((): AccountSession | undefined => {
    if (!needsSignIn(runtime())) return undefined;
    if (props.sessions.user()) return { state: 'in', signIn: () => props.sso.login() };
    if (props.email.state() !== 'none' || (emailSignIn.offered() && !props.sessions.active())) {
      return {
        state: props.email.state() === 'in' ? 'in' : props.email.state() === 'ended' ? 'expired' : 'out',
        here: true,
        signIn: () => {
          // Asked again while the page still holds a token: the server has refused it.
          props.email.end();
          setAccountsOpen(false);
          setSignInOpen(true);
        },
      };
    }
    return props.sessions.active() ? { state: 'expired', signIn: () => props.sso.addLogin() } : { state: 'out', signIn: () => props.sso.login() };
  });
  const target = { baseUrl: () => stores.connection.serverUrl(), token: props.token };
  // The agent column: local mode with an agent host. Once seen, it stays while the host starts again (the column says so).
  const agentOn = createMemo<boolean>((was) => {
    const r = runtime();
    return r === null ? was === true : r.mode === 'local' && (was === true || r.features.agent_dock);
  });
  const agentOpen = () => agentOn() && stores.prefs.state.agent_open;
  const toggleAgent = () => stores.prefs.set('agent_open', !stores.prefs.state.agent_open);
  const [agentShown, setAgentShown] = createSignal(false);
  createEffect(agentOn, (on) => {
    if (!on) return undefined;
    // On the window: the terminal in the column lets this chord through.
    const onKey = (e: KeyboardEvent) => {
      if (!isToggleChord(e)) return;
      e.preventDefault();
      if (!e.repeat) toggleAgent();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  // A conditional order the server fired (take profit, stop loss, trailing stop, stop): a toast and the history.
  onCleanup(
    props.bus.onConditional((o) => {
      const what = `${KIND_LABEL[o.kind]}: ${o.side} ${o.amount} ${o.symbol}`;
      if (o.status === 'placed') stores.notifications.add({ type: 'success', title: `${KIND_LABEL[o.kind]} fired`, message: `${what} on ${o.exchange}, order ${o.order_id ?? '—'}` });
      else if (o.status === 'failed') stores.notifications.add({ type: 'error', title: `${KIND_LABEL[o.kind]} failed`, message: `${what}: ${o.message ?? 'the exchange refused it'}`, persistent: true });
    }),
  );
  noticeSignInEnd({
    state: () => (!needsSignIn(runtime()) ? 'other' : props.sessions.user() ? 'in' : props.renewal.ended() ? 'ended' : 'other'),
    orders: () => props.bus.conditionals(),
    notifications: stores.notifications,
  });
  // Off-lists of the Module Store: the stream names the user; before that the
  // saved copy counts when this browser has the identity that saved it.
  const owner = () => props.stream.userId() ?? stores.userSettings.ownerAtStart(props.identity());
  const offWidgets = () => stores.userSettings.builtinOff(owner());
  // The user's portfolio across exchange accounts: the Balance widget and the footer share it.
  refreshRecovered(props.bus, props.data);
  const portfolio = createPortfolio({ bus: props.bus, owner: props.identity, signedIn: () => signedIn() || !needsSignIn(runtime()) });
  // Server modules: loaded once the user is known, again when the user hides or shows one.
  const modulesOff = () => stores.userSettings.modulesOff(owner());
  const moduleHost = createModuleHost({ target, hidden: modulesOff });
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
  // Data Provider Settings: open market data moves to the chosen method and provider at once.
  // Signed in or out with an email, without a reload: the stream follows now, not at its next token check.
  createEffect(
    () => props.email.token(),
    () => props.stream.checkToken(),
    { defer: true },
  );
  createEffect(
    () => `${stores.connection.state.fetch.method}|${stores.connection.state.fetch.provider ?? ''}`,
    () => props.data.refresh(),
    { defer: true },
  );

  return (
    <>
      <BackendGate connection={stores.connection} token={props.token} hasSso={() => props.sessions.user() !== null} signInOver={identitySaved} emailSignIn={emailSignIn.offered} onRuntime={setRuntime} onServerChange={() => props.stream.retarget()}>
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
            target,
            settings: { builtinOff: offWidgets, modulesOff, set: (key, value) => void props.bus.settings.set(key, value) },
            modules: moduleHost,
            accounts: { manageable: accountsManageable, open: openAccounts },
          }}
          look={() => themeLook(TERMINAL_THEMES.find((t) => t.id === appearance.active().id))}
          header={
            <TabNavigation
              workspace={stores.workspace}
              groups={stores.groups}
              bus={props.bus}
              notifications={stores.notifications}
              appearance={appearance}
              sso={props.sso}
              sessions={props.sessions}
              email={emailSignIn}
              ssoEnabled={() => needsSignIn(runtime())}
              signInEnded={() => props.renewal.ended()}
              accounts={accountsManageable}
              onOpenAccounts={openAccounts}
              agent={agentOn}
              agentOpen={agentOpen}
              onToggleAgent={toggleAgent}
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
        {/* Exchange keys an old version left in this browser. After the server has said how it signs people in. */}
        <Show when={runtime() && props.app.oldKeys}>
          {(storage) => (
            <Loading>
              <OldKeysNotice storage={storage()} bus={props.bus} notifications={stores.notifications} session={accountSession()} identity={props.identity} />
            </Loading>
          )}
        </Show>
        {/* A local install has no site whose visits are counted. */}
        <Show when={runtime()?.mode !== 'local'}>
          <CookieNotice prefs={stores.prefs} />
        </Show>
        {/* The bottom-left corner: the balance footer and the version of the client and the server. */}
        <div class="fixed bottom-2 left-2 z-[4000] flex items-center gap-2 max-md:hidden">
          <BalanceFooter portfolio={portfolio} />
          <div class="pointer-events-none text-[10px] text-terminal-muted/60" data-testid="app-version" data-pm-volatile="env">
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
      <Show when={mustReload()}>{(reason) => <ReloadDialog reason={reason()} />}</Show>
      <Show when={agentOpen()}>
        <Errored fallback={(err, reset) => <LoadFailed what="The agent column" error={err()} onRetry={reset} onClose={toggleAgent} />}>
          <Loading>
            <AgentColumn bus={props.bus} prefs={stores.prefs} target={target} onClose={toggleAgent} onShown={setAgentShown} />
          </Loading>
        </Errored>
      </Show>
      <Show when={!agentShown()}>
        <OrderProposals bus={props.bus} />
      </Show>
    </>
  );
}

/** The page cannot go on with this server (reloadReason): a native modal asks for a reload. */
function ReloadDialog(props: { reason: string }) {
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
        {props.reason}
      </p>
      <button type="button" autofocus class="rounded-ui bg-brand px-3 py-1.5 text-brand-ink" onClick={() => location.reload()}>
        Reload
      </button>
    </dialog>
  );
}
