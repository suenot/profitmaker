// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BackendGate from './BackendGate';
import { expectedServerMode, forgetServerModes } from '../services/serverMode';
import { useDataProviderStore } from '../store/dataProviderStore';
import { clearAllSessions, upsertSession } from '../services/sessionManager';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SERVER = 'http://gate.test:3001';

let container: HTMLDivElement;
let root: Root;
let initial: ReturnType<typeof useDataProviderStore.getState>;

/** A server whose /health answers with `health`; every other call gets an empty JSON list. */
function serve(health: () => Response): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input) === `${SERVER}/health` ? health() : new Response('[]', { status: 200 }),
    ),
  );
}

const json = (body: unknown) => (): Response => new Response(JSON.stringify(body), { status: 200 });

// settle() waits on the real clock, also while a test fakes setTimeout.
const realSetTimeout = globalThis.setTimeout;

/** Let pending health checks, mode reads, auth checks and renders finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => realSetTimeout(resolve, 0));
    });
  }
}

/** Render the gate and let its health check, mode read and auth check finish. */
async function renderGate(): Promise<void> {
  act(() =>
    root.render(
      <BackendGate>
        <div data-testid="terminal" />
      </BackendGate>,
    ),
  );
  await settle();
}

/** Fire the connection screen's next re-check and let it finish. */
async function nextRetry(): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(10_000);
  });
  await settle();
}

const terminalShown = (): boolean => container.querySelector('[data-testid="terminal"]') !== null;

beforeEach(() => {
  initial = useDataProviderStore.getState();
  useDataProviderStore.getState().updateProvider('primary-server', { config: { serverUrl: SERVER } });
  forgetServerModes();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useDataProviderStore.setState(initial, true);
  forgetServerModes();
  clearAllSessions();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('BackendGate opens the terminal only once it has read the server mode (#201)', () => {
  it('opens on a server that reports its mode, and remembers that mode', async () => {
    serve(json({ status: 'ok', demo: true }));
    await renderGate();
    expect(terminalShown()).toBe(true);
    expect(expectedServerMode(SERVER)).toBe('demo');
  });

  it('opens on a server too old to report a mode', async () => {
    serve(json({ status: 'ok', version: '0.4.0' }));
    await renderGate();
    expect(terminalShown()).toBe(true);
    expect(expectedServerMode(SERVER)).toBeNull();
  });

  it('stays on the connection screen, saying why, when /health answers with something unreadable', async () => {
    serve(() => new Response('<!doctype html><title>app</title>', { status: 200 }));
    await renderGate();
    expect(terminalShown()).toBe(false);
    expect(container.textContent).toContain('its status (/health) could not be read');
  });

  it('stays on the connection screen, without that reason, when the server is down', async () => {
    serve(() => new Response('down', { status: 503 }));
    await renderGate();
    expect(terminalShown()).toBe(false);
    expect(container.textContent).toContain('Connect to the trading server');
    expect(container.textContent).not.toContain('could not be read');
  });
});

describe('BackendGate checks a blocked server again until it can open (#201)', () => {
  beforeEach(() => {
    // Only the gate's timers are faked: fetches and renders still settle on real ones.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  it('opens the terminal by itself once a server that was down answers', async () => {
    let up = false;
    serve(() => (up ? json({ status: 'ok', demo: false })() : new Response('down', { status: 503 })));
    await renderGate();
    expect(terminalShown()).toBe(false);

    await nextRetry();
    expect(terminalShown()).toBe(false);
    expect(container.textContent).toContain('Connect to the trading server');

    up = true;
    await nextRetry();
    expect(terminalShown()).toBe(true);
    expect(expectedServerMode(SERVER)).toBe('live');
  });

  it('opens the terminal by itself once an unreadable /health becomes readable', async () => {
    let readable = false;
    serve(() =>
      readable ? json({ status: 'ok', demo: true })() : new Response('<!doctype html><title>app</title>', { status: 200 }),
    );
    await renderGate();
    expect(container.textContent).toContain('could not be read');

    readable = true;
    await nextRetry();
    expect(terminalShown()).toBe(true);
    expect(expectedServerMode(SERVER)).toBe('demo');
  });

  it('updates the reason after each failed re-check and keeps what was typed', async () => {
    let health = (): Response => new Response('down', { status: 503 });
    serve(() => health());
    await renderGate();
    const input = container.querySelector<HTMLInputElement>('#cs-server-url');
    if (!input) throw new Error('the connection screen has no server URL input');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'http://draft.test:9');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).not.toContain('could not be read');

    health = () => new Response('<!doctype html><title>app</title>', { status: 200 });
    await nextRetry();
    expect(container.textContent).toContain('could not be read');

    health = () => new Response('down', { status: 503 });
    await nextRetry();
    expect(container.textContent).not.toContain('could not be read');
    expect(container.querySelector<HTMLInputElement>('#cs-server-url')?.value).toBe('http://draft.test:9');
    expect(terminalShown()).toBe(false);
  });

  it('opens with the result of a successful re-check, without checking again', async () => {
    // The first checks fail, the re-check (health, then mode) succeeds, and every
    // later /health fails: a gate that checked again would fall back to a new screen.
    let calls = 0;
    serve(() => {
      calls += 1;
      return calls === 3 || calls === 4 ? json({ status: 'ok', demo: true })() : new Response('down', { status: 503 });
    });
    await renderGate();
    expect(calls).toBe(2);
    await nextRetry();
    expect(terminalShown()).toBe(true);
    expect(calls).toBe(4);
  });

  it('opens after a re-check whose auth check hangs, once that check times out', async () => {
    let up = false;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === `${SERVER}/health`) {
          return Promise.resolve(up ? json({ status: 'ok', demo: false })() : new Response('down', { status: 503 }));
        }
        // The auth check never gets an answer; only its timeout ends it.
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }),
    );
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    await renderGate();
    expect(terminalShown()).toBe(false);

    up = true;
    await nextRetry();
    expect(terminalShown()).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    await settle();
    expect(terminalShown()).toBe(true);
    expect(expectedServerMode(SERVER)).toBe('live');
  });
});

/** An unsigned JWT that expires in an hour: enough for the session store, which only decodes it. */
function jwt(sub: string): string {
  const part = (value: object): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_');
  return `${part({ alg: 'none', typ: 'JWT' })}.${part({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

const bannerShown = (): boolean => (container.textContent ?? '').includes('The server needs an access token');

describe('BackendGate hides the access-token banner once an SSO session lands (#204)', () => {
  it('shows the banner after a rejected auth check and hides it when a fresh sign-in lands', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === `${SERVER}/health`
          ? new Response(JSON.stringify({ status: 'ok', demo: false }), { status: 200 })
          : new Response(JSON.stringify({ error: 'Access token required' }), { status: 401 }),
      ),
    );
    await renderGate();
    expect(terminalShown()).toBe(true);
    expect(bannerShown()).toBe(true);

    act(() => {
      upsertSession(jwt('sso-user'), { userId: 'sso-user', email: 'user@example.test', username: null, roles: {} });
    });
    await settle();
    expect(bannerShown()).toBe(false);
  });
});
