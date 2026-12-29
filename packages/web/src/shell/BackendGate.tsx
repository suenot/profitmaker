import { Match, Show, Switch, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import { apiToken, setApiToken } from '../server/credentials';
import { ApiError, canSendToken, request } from '../server/http';
import { loadRuntime } from '../server/runtime';
import type { Connection } from '../state/connection';

/**
 * The terminal opens once the server answered GET /api/runtime: it can trade
 * as soon as it opens, so it must know the server's mode first (#201). A
 * server that cannot be reached gets the connection screen, checked again
 * every 10 s; once open, a 30 s check shows a banner when the server is gone.
 * A server that refuses this browser's token (and no SSO sign-in) shows a
 * banner with a token form. The banners stand under the top bar: its sign-in
 * button and the tabs stay in reach. A banner publishes its height as
 * --pm-banner, and on a phone the widget area starts below it.
 */

function Banner(props: { class: string; testid?: string; children: JSX.Element }) {
  let el!: HTMLDivElement;
  onSettled(() => {
    const root = document.documentElement;
    const publish = () => root.style.setProperty('--pm-banner', `${el.offsetHeight}px`);
    publish();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(publish);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--pm-banner');
    };
  });
  return (
    <div ref={(node) => (el = node)} role="alert" class={[BANNER, props.class]} data-testid={props.testid}>
      {props.children}
    </div>
  );
}

type GateStatus = 'checking' | 'connected' | 'unreachable';
const RETRY_MS = 10_000;
const POLL_MS = 30_000;
const BANNER = 'fixed inset-x-0 top-12 z-[1000] px-4 py-1.5 text-center text-sm text-white';

export function BackendGate(props: {
  connection: Connection;
  token: () => string | undefined;
  hasSso: () => boolean;
  /** The saved sign-in is over: the top bar asks to sign in again, so no banner asks for a token. */
  signInOver?: () => boolean;
  /** The server signs people in with an email too. */
  emailSignIn?: () => boolean;
  onRuntime: (info: RuntimeInfo) => void;
  /** The connection screen saved another server or token. */
  onServerChange: () => void;
  children: JSX.Element;
}) {
  const [status, setStatus] = createSignal<GateStatus>('checking');
  const [down, setDown] = createSignal(false);
  const [unauthorized, setUnauthorized] = createSignal(false);
  const [tokenForm, setTokenForm] = createSignal(false);
  const target = { baseUrl: () => props.connection.serverUrl(), token: props.token };

  /** Reads the runtime; true when the server answered. */
  const probe = async (): Promise<boolean> => {
    try {
      props.onRuntime(await loadRuntime(target));
      return true;
    } catch {
      return false;
    }
  };
  /** An authenticated read: false when the server refuses the token. */
  const authed = async (): Promise<boolean> => {
    if (props.hasSso()) return true;
    // Without a token the answer is a certain 401: do not ask for one.
    if (!props.token()) return false;
    try {
      await request(target, 'GET', '/api/v2/providers', undefined, { timeoutMs: 5000 });
      return true;
    } catch (err) {
      return !(err instanceof ApiError && (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN'));
    }
  };

  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  onCleanup(stopTimer);

  const open = async () => {
    stopTimer();
    setStatus('checking');
    if (await probe()) {
      setStatus('connected');
      setDown(false);
      setUnauthorized(!(await authed()));
      timer = setInterval(() => void probe().then((ok) => setDown(!ok)), POLL_MS);
      return;
    }
    setStatus('unreachable');
    timer = setInterval(async () => {
      if (await probe()) {
        stopTimer();
        setStatus('connected');
        setDown(false);
        setUnauthorized(!(await authed()));
        timer = setInterval(() => void probe().then((ok) => setDown(!ok)), POLL_MS);
      }
    }, RETRY_MS);
  };
  onSettled(() => {
    void open();
  });
  // A sign-in, a sign-out or another token: check again whether the server
  // accepts us. Only the latest check may set the banner.
  let check = 0;
  createEffect(
    () => [props.hasSso(), props.token()] as const,
    () => {
      if (status() !== 'connected') return;
      const n = ++check;
      void authed().then((ok) => {
        if (n === check) setUnauthorized(!ok);
      });
    },
  );

  return (
    <Switch>
      <Match when={status() === 'checking'}>
        <div class="flex min-h-screen w-full items-center justify-center bg-terminal-bg">
          <div class="animate-pulse text-sm text-terminal-text/70">Connecting to the trading server…</div>
        </div>
      </Match>
      <Match when={status() === 'unreachable' || tokenForm()}>
        <ConnectionScreen
          connection={props.connection}
          reason={tokenForm() ? "The server answered, but it rejected this browser's access token." : undefined}
          onConnected={() => {
            setTokenForm(false);
            setUnauthorized(false);
            props.onServerChange();
            void open();
          }}
        />
      </Match>
      <Match when={status() === 'connected'}>
        <Show when={down()}>
          <Banner class="bg-red-600/90">Backend disconnected — retrying every 30s. Live data may be stale.</Banner>
        </Show>
        <Show when={unauthorized() && !props.hasSso() && !props.signInOver?.() && !down()}>
          <Banner class="bg-amber-600/95" testid="token-banner">
            The server needs an access token.{' '}
            <button type="button" class="font-medium underline" onClick={() => setTokenForm(true)}>
              Enter token
            </button>{' '}
            or {props.emailSignIn?.() ? 'sign in' : 'sign in with MarketMaker'} (top right).
          </Banner>
        </Show>
        {props.children}
      </Match>
    </Switch>
  );
}

type TestState = 'idle' | 'testing' | 'ok' | 'fail';

/** Server URL and access token, tested, then saved (URL in the connection document, token in localStorage). */
export function ConnectionForm(props: { connection: Connection; onConnected: () => void; saveLabel?: string }) {
  const [url, setUrl] = createSignal(props.connection.serverUrl());
  const [token, setToken] = createSignal(apiToken() ?? '');
  const [state, setState] = createSignal<TestState>('idle');
  const [message, setMessage] = createSignal('');

  /** Tests one snapshot of the form, so what is saved is what was tested. */
  const test = async (snap: { base: string; token: string }): Promise<boolean> => {
    setState('testing');
    setMessage('');
    const { base, token: t } = snap;
    try {
      if (t && !canSendToken(`${base}/api/v2/providers`)) {
        setState('fail');
        setMessage(`Refusing to send the access token over plain HTTP to ${new URL(base).host}: use https.`);
        return false;
      }
      const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) });
      if (!health.ok) throw new Error(`HTTP ${health.status}`);
      const data = (await health.json().catch(() => ({}))) as { version?: string; ccxtVersion?: string; db?: boolean };
      const auth = await fetch(`${base}/api/v2/providers`, { headers: t ? { authorization: `Bearer ${t}` } : {}, signal: AbortSignal.timeout(5000) });
      if (auth.status === 401 || auth.status === 403) {
        setState('fail');
        setMessage(t ? 'Server reachable, but it rejected this access token (check API_TOKEN on the server).' : 'Server reachable, but it needs an access token: enter the API_TOKEN the server was started with.');
        return false;
      }
      setState('ok');
      setMessage(`Server reachable — v${data.version ?? '?'} • ccxt ${data.ccxtVersion ?? '?'} • db ${data.db ? 'ok' : 'down'}`);
      return true;
    } catch (err) {
      setState('fail');
      setMessage(`Could not connect: ${err instanceof Error ? err.message : 'Unknown error'}`);
      return false;
    }
  };
  const snapshot = () => ({ base: url().trim().replace(/\/+$/, ''), token: token() });
  const save = async () => {
    const snap = snapshot();
    const ok = await test(snap);
    props.connection.setServerUrl(snap.base);
    setApiToken(snap.token || null);
    if (ok) props.onConnected();
  };

  return (
    <div class="space-y-4">
      <label class="block space-y-2 text-sm">
        <span>Server URL</span>
        <input class="w-full rounded-ui border border-terminal-border bg-terminal-bg px-3 py-2 outline-none focus:border-brand-text" value={url()} onInput={(e) => setUrl(e.currentTarget.value)} placeholder="http://localhost:3001" />
      </label>
      <label class="block space-y-2 text-sm">
        <span>Access token</span>
        <input type="password" class="w-full rounded-ui border border-terminal-border bg-terminal-bg px-3 py-2 outline-none focus:border-brand-text" value={token()} onInput={(e) => setToken(e.currentTarget.value)} placeholder="API token" />
      </label>
      <Show when={message()}>
        <p class={`text-sm ${state() === 'ok' ? 'text-green-500' : 'text-red-500'}`}>{message()}</p>
      </Show>
      <div class="flex gap-2">
        <button type="button" class="rounded-ui border border-terminal-border px-3 py-2 text-sm hover:bg-terminal-accent disabled:opacity-50" disabled={state() === 'testing' || !url()} onClick={() => void test(snapshot())}>
          {state() === 'testing' ? 'Testing…' : 'Test connection'}
        </button>
        <button type="button" class="rounded-ui bg-brand px-3 py-2 text-sm text-brand-ink hover:opacity-90 disabled:opacity-50" disabled={state() === 'testing' || !url()} onClick={() => void save()}>
          {props.saveLabel ?? 'Save & connect'}
        </button>
      </div>
    </div>
  );
}

/** The full-page connection screen: the form, when no server answers. */
export function ConnectionScreen(props: { connection: Connection; reason?: string | undefined; onConnected: () => void }) {
  return (
    <div class="flex min-h-screen w-full items-center justify-center bg-terminal-bg p-4" data-testid="connection-screen">
      <div class="w-full max-w-md rounded-window border border-terminal-border bg-terminal-widget p-6 text-terminal-text shadow-xl">
        <h1 class="mb-4 text-lg font-semibold">Connect to the trading server</h1>
        <p class="mb-4 text-sm text-terminal-muted">Profitmaker runs against its server. Enter its URL and access token to continue.</p>
        <Show when={props.reason}>
          <p class="mb-4 text-sm text-amber-500">{props.reason}</p>
        </Show>
        <ConnectionForm connection={props.connection} onConnected={props.onConnected} />
      </div>
    </div>
  );
}
