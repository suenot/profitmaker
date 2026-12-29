import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { Connection } from '../state/connection';
import { BackendGate } from './BackendGate';

const runtime = {
  mode: 'selfhost',
  version: '3.68.0',
  contract: { version: '1.18.0', major: 1 },
  demo: false,
  features: { agent_dock: false, local_files: false, keychain: false, sso: true, stream_v2: true, news: false, signals: false, conditional_needs_sign_in: false },
};
const settle = async () => {
  await new Promise((r) => setTimeout(r, 5));
  flush();
};

beforeEach(() => {
  vi.stubGlobal('fetch', async (url: string) =>
    String(url).endsWith('/api/runtime')
      ? new Response(JSON.stringify(runtime))
      : new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'no' } }), { status: 401 }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BackendGate', () => {
  it('asks for a token under the top bar, and not when a saved sign-in is over', async () => {
    const [over, setOver] = createSignal(false);
    render(() => (
      <BackendGate connection={{ serverUrl: () => 'http://localhost:3001' } as Connection} token={() => undefined} hasSso={() => false} signInOver={over} onRuntime={() => {}} onServerChange={() => {}}>
        <p>terminal</p>
      </BackendGate>
    ));
    await settle();
    await settle();
    expect(screen.getByText('terminal')).toBeTruthy();
    // The top bar is 48 px (h-12) with the sign-in button in it.
    expect(screen.getByTestId('token-banner').className).toContain('top-12');
    expect(screen.getByTestId('token-banner').textContent).toContain('sign in with MarketMaker (top right)');
    // The phone layout makes room for the banner by its height.
    expect(document.documentElement.style.getPropertyValue('--pm-banner')).toBe('0px');
    setOver(true);
    flush();
    expect(screen.queryByTestId('token-banner')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--pm-banner')).toBe('');
  });
});
