import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { createConnection } from '../state/connection';
import DataDebugBody from './datasource/Debug';
import DataSettingsBody from './datasource/Settings';
import DataSetupBody from './datasource/Setup';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

function system() {
  const connection = createConnection(createDocHost({ backend: memoryBackend() }));
  const reconnect = vi.fn();
  return {
    connection,
    reconnect,
    env: {
      connection,
      stream: { state: () => 'open' as const, failures: () => 2, connectionId: () => 'c-9', reconnect },
      runtime: () => ({ mode: 'cloud' as const, version: '3.44.0', contract: { version: '1.6.0', major: 1 }, demo: true, features: {} as never }),
    },
  };
}

function mount(Body: typeof DataSettingsBody, type: string, sys: ReturnType<typeof system>, query: ReturnType<typeof vi.fn> = vi.fn()) {
  const f = fakeData();
  const data = { ...f.data, stats: () => [{ key: 'market:binance:spot:BTC/USDT:orderbook', refs: 2, topic: 'book:binance', status: 'live' }, { key: 'market:binance:spot:BTC/USDT:candles:1h', refs: 1, topic: undefined, status: 'polling' }] };
  const r = envFor(type, {}, data as never, { system: sys.env as never, bus: { query } as never });
  render(() => <Body {...r.env} />);
  return r;
}

describe('data provider widgets', () => {
  it('switches the fetching method, applies the intervals and lists the subscriptions', () => {
    const sys = system();
    mount(DataSettingsBody, 'dataProviderSettings', sys);
    expect(document.querySelectorAll('[data-pm-subscription]')).toHaveLength(2);
    expect(screen.getByText('Active subscriptions')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'REST (polling)' }));
    flush();
    expect(sys.connection.state.fetch.method).toBe('rest');
    fireEvent.input(screen.getByLabelText('Trades interval'), { target: { value: '2500' } });
    flush();
    fireEvent.click(screen.getByText('Apply'));
    flush();
    expect(sys.connection.state.fetch.rest_intervals_ms.trades).toBe(2500);
  });

  it('shows the server and its providers with their health', async () => {
    const sys = system();
    const query = vi.fn(async () => ({
      providers: [
        { id: 'ccxt', display_name: 'CCXT', kind: 'builtin', priority: 10, capabilities: { exchanges: '*', markets: ['spot', 'futures'], data: {}, trading: true }, health: { status: 'ok', consecutive_failures: 0, last_ok_ts_us: 1, last_error: null, last_error_ts_us: null, retry_at_ts_us: null } },
        { id: 'remote-x', display_name: 'Remote X', kind: 'remote', priority: 20, capabilities: { exchanges: ['binance'], markets: ['spot'], data: {}, trading: false }, health: { status: 'down', consecutive_failures: 3, last_ok_ts_us: null, last_error: 'timeout', last_error_ts_us: 1_700_000_000_000_000, retry_at_ts_us: null } },
      ],
    }));
    mount(DataSetupBody as never, 'dataProviderSetup', sys, query);
    for (let i = 0; i < 3; i++) await tick();
    flush();
    expect(query).toHaveBeenCalledWith('providers.list', {});
    expect(document.querySelector('[data-pm-provider="ccxt"]')!.textContent).toContain('builtin · priority 10 · every exchange · spot, futures · trading');
    expect(document.querySelector('[data-pm-provider="remote-x"]')!.textContent).toContain('Last error');
    expect(document.body.textContent).toContain('3.44.0 · contract 1.6.0 · cloud · demo');
    expect(document.body.textContent).toContain('open · 2 failed attempts');
    fireEvent.click(screen.getByText('Change server…'));
    flush();
    expect(screen.getByText('Test connection')).toBeTruthy();
    expect(screen.getByText('Save & reload')).toBeTruthy();
  });

  it('debug: lists the subscriptions and reconnects the stream', () => {
    const sys = system();
    mount(DataDebugBody as never, 'dataProviderDebug', sys);
    expect(document.body.textContent).toContain('connection c-9');
    fireEvent.click(screen.getByText('Reconnect stream'));
    expect(sys.reconnect).toHaveBeenCalled();
  });
});
