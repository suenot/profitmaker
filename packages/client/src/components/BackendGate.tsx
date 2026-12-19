import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useDataProviderStore } from '../store/dataProviderStore';
import ConnectionScreen from './ConnectionScreen';
import { resolveServerToken } from '../modules/api';
import { getSsoToken, useSsoStore } from '../services/ssoClient';
import { learnServerModes, readServerMode } from '../services/serverMode';

type GateStatus = 'checking' | 'connected' | 'unreachable';

type Providers = ReturnType<typeof useDataProviderStore.getState>['providers'];

/** The urls of the Profitmaker servers the terminal talks to. */
const profitmakerServers = (providers: Providers): string[] =>
  Object.values(providers).flatMap((provider) => {
    const url = (provider?.config as { serverUrl?: string } | undefined)?.serverUrl;
    return provider?.type === 'ccxt-server' && url ? [url] : [];
  });

const RUNTIME_POLL_MS = 30_000;
// How often the connection screen checks again a server that was down or whose
// /health could not be read.
const UNREACHABLE_RETRY_MS = 10_000;
// How long the health and auth checks wait for an answer.
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Gates the terminal behind a reachable ccxt-server backend.
 *
 * On mount it health-checks the primary-server provider and reads its mode:
 *   checking   → spinner
 *   connected  → render the terminal (children)
 *   unreachable→ ConnectionScreen (URL/token entry + test), checking again
 *                every 10s, so a server that comes back opens the terminal
 *
 * Once connected, a 30s runtime poll keeps watch; if the backend drops it shows
 * a non-blocking banner over the still-rendered terminal rather than ejecting
 * the user back to the connection screen.
 */
const BackendGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const providers = useDataProviderStore((s) => s.providers);
  const primary = providers['primary-server'];
  const serverUrl = (primary?.config as { serverUrl?: string } | undefined)?.serverUrl;

  const [status, setStatus] = useState<GateStatus>('checking');
  const [runtimeDisconnected, setRuntimeDisconnected] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
  const [showTokenForm, setShowTokenForm] = useState(false);
  // The server answered /health, but its body was not a status this page could read.
  const [healthUnreadable, setHealthUnreadable] = useState(false);
  // Bumped when the connection screen reports success: the gate checks again.
  const [attempt, setAttempt] = useState(0);
  // The auth check passes every SSO user, but on a fresh sign-in the session
  // can land after that check ran (see "SSO race recovery" in main.tsx). Read
  // the session here too, so the banner hides as soon as it lands (#204).
  const ssoToken = useSsoStore().token;
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const checkHealth = useCallback(async (): Promise<boolean> => {
    if (!serverUrl) return false;
    try {
      const base = serverUrl.replace(/\/$/, '');
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      const response = await fetch(`${base}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      return response.ok;
    } catch {
      return false;
    }
  }, [serverUrl]);

  // /health is public, so a reachable server can still reject every data call.
  // Self-hosters hit this on first run (API_TOKEN set, browser has no token).
  // Probe one authenticated read; skip it for SSO users, whose token the
  // server verifies against the auth service.
  const checkAuth = useCallback(async (): Promise<boolean> => {
    if (!serverUrl || getSsoToken()) return true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const token = resolveServerToken();
      const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/exchange/list`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: controller.signal,
      });
      return response.status !== 401 && response.status !== 403;
    } catch {
      return true; // network errors and timeouts are the health check's job
    } finally {
      clearTimeout(timeout);
    }
  }, [serverUrl]);

  // Read the mode (demo or live) of every server this page talks to, once
  // each: requests carry it, and a server restarted in the other mode refuses
  // this page's trading until it is reloaded (#201).
  useEffect(() => {
    learnServerModes(profitmakerServers(providers));
  }, [providers]);

  // Initial gate check (re-runs whenever the server URL changes).
  useEffect(() => {
    let cancelled = false;
    setStatus('checking');
    checkHealth().then(async (healthy) => {
      if (cancelled) return;
      // The terminal can trade as soon as it opens, so it opens only once it has
      // read the server's mode (#201). A /health it cannot read counts as down.
      const ok = healthy && !!serverUrl && (await readServerMode(serverUrl));
      if (cancelled) return;
      setHealthUnreadable(healthy && !ok);
      setStatus(ok ? 'connected' : 'unreachable');
      setRuntimeDisconnected(false);
      if (ok) {
        const authed = await checkAuth();
        if (!cancelled) setUnauthorized(!authed);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [checkHealth, checkAuth, serverUrl, attempt]);

  // While the connection screen shows, check again on a timer, so a server that
  // comes back, or whose /health becomes readable, opens the terminal by itself.
  // A failed check only updates the reason on the screen, and a successful one
  // opens the terminal with its own result instead of checking again, so the
  // screen, and whatever was typed into it, stays until the terminal opens.
  useEffect(() => {
    if (status !== 'unreachable' || !serverUrl) return;
    let cancelled = false;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const healthy = await checkHealth();
        const known = healthy && (await readServerMode(serverUrl));
        const authed = known ? await checkAuth() : true;
        if (cancelled) return;
        setHealthUnreadable(healthy && !known);
        if (!known) return;
        setRuntimeDisconnected(false);
        setUnauthorized(!authed);
        setStatus('connected');
      } finally {
        busy = false;
      }
    }, UNREACHABLE_RETRY_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [status, checkHealth, checkAuth, serverUrl]);

  // Runtime poll once connected.
  useEffect(() => {
    if (status !== 'connected') return;
    pollRef.current = setInterval(async () => {
      const ok = await checkHealth();
      setRuntimeDisconnected(!ok);
      // Asks again every server whose mode could not be read; one read once is not asked again.
      learnServerModes(profitmakerServers(useDataProviderStore.getState().providers));
    }, RUNTIME_POLL_MS);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [status, checkHealth]);

  if (status === 'checking') {
    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-terminal-bg">
        <div className="text-terminal-text/70 text-sm animate-pulse">Connecting to the trading server…</div>
      </div>
    );
  }

  if (status === 'unreachable') {
    return (
      <ConnectionScreen
        reason={
          healthUnreadable
            ? 'The server answered, but its status (/health) could not be read. Check the URL and try again.'
            : undefined
        }
        onConnected={() => setAttempt((n) => n + 1)}
      />
    );
  }

  if (showTokenForm) {
    return (
      <ConnectionScreen
        reason="The server answered, but it rejected this browser's access token."
        onConnected={() => {
          setShowTokenForm(false);
          setUnauthorized(false);
        }}
      />
    );
  }

  return (
    <>
      {runtimeDisconnected && (
        <div
          role="alert"
          className="fixed top-0 inset-x-0 z-[1000] bg-red-600/90 text-white text-sm text-center py-1.5 px-4"
        >
          Backend disconnected — retrying every 30s. Live data may be stale.
        </div>
      )}
      {unauthorized && !ssoToken && !runtimeDisconnected && (
        <div
          role="alert"
          className="fixed top-0 inset-x-0 z-[1000] bg-amber-600/95 text-white text-sm text-center py-1.5 px-4"
        >
          The server needs an access token.{' '}
          <button type="button" className="underline font-medium" onClick={() => setShowTokenForm(true)}>
            Enter token
          </button>{' '}
          or sign in with MarketMaker (top right).
        </div>
      )}
      {children}
    </>
  );
};

export default BackendGate;
