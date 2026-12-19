// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BackendGate from './BackendGate';
import { expectedServerMode, forgetServerModes } from '../services/serverMode';
import { useDataProviderStore } from '../store/dataProviderStore';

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

/** Render the gate and let its health check, mode read and auth check finish. */
async function renderGate(): Promise<void> {
  act(() =>
    root.render(
      <BackendGate>
        <div data-testid="terminal" />
      </BackendGate>,
    ),
  );
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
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
  vi.unstubAllGlobals();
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
