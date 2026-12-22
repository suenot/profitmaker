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

function mount(Body: typeof DataSettingsBody, type: string, sys: ReturnType<typeof system>, query: ReturnType<typeof vi.fn> = vi.fn(async () => ({ providers: [] }))) {
  const f = fakeData();
  const data = { ...f.data, stats: () => [{ key: 'market:binance:spot:BTC/USDT:orderbook', refs: 2, topic: 'book:binance', status: 'live', provider: 'ccxt' }, { key: 'market:binance:spot:BTC/USDT:candles:1h', refs: 1, topic: null, status: 'polling', provider: null }] };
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

  const provider = (id: string, over: Record<string, unknown> = {}) => ({
    id, display_name: id.toUpperCase(), kind: 'remote', priority: 20,
    capabilities: { exchanges: ['bybit', 'gate'], markets: ['spot'], data: { trades: { fetch: false, stream: 'push' } }, trading: false },
    health: { status: 'ok', consecutive_failures: 0, last_ok_ts_us: 1, last_error: null, last_error_ts_us: null, retry_at_ts_us: null }, ...over,
  });
  const settle = async () => {
    for (let i = 0; i < 3; i++) await tick();
    flush();
  };

  it('offers the providers of live data when there is a choice, and says what the choice means', async () => {
    const sys = system();
    const query = vi.fn(async () => ({
      providers: [
        provider('ccxt', { capabilities: { exchanges: '*', markets: ['spot', 'futures'], data: { trades: { fetch: true, stream: 'push' } }, trading: true } }),
        provider('md', { health: { status: 'down', consecutive_failures: 3, last_ok_ts_us: null, last_error: 'timeout', last_error_ts_us: 1, retry_at_ts_us: null } }),
        provider('history', { capabilities: { exchanges: ['bybit'], markets: ['spot'], data: { candles: { fetch: true, stream: null } }, trading: false } }),
      ],
    }));
    mount(DataSettingsBody, 'dataProviderSettings', sys, query);
    await settle();
    const group = screen.getByRole('radiogroup', { name: 'Live data provider' });
    const radios = [...group.querySelectorAll('[role="radio"]')];
    // The one that only answers requests is no source of live data.
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual(['Automatic', 'CCXT', 'MD']);
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(radios[1]!.textContent).toContain('Every exchange, spot and futures.');
    expect(radios[2]!.textContent).toContain('bybit and gate, spot. Not answering now.');
    expect(document.querySelector('[data-pm-live-provider-note]')).toBeNull();
    expect(document.querySelector('[data-pm-subscription]')!.textContent).toContain('CCXT');
    fireEvent.click(radios[2]!);
    flush();
    expect(sys.connection.state.fetch.provider).toBe('md');
    expect(group.querySelector('[aria-checked="true"]')!.getAttribute('aria-label')).toBe('MD');
    expect(document.querySelector('[data-pm-live-provider-note]')!.textContent).toBe('What MD does not carry stays automatic. If MD stops, its widgets wait for it and do not switch.');
    // Polling asks the server, which picks: no choice of a live provider then.
    fireEvent.click(screen.getByRole('radio', { name: 'REST (polling)' }));
    flush();
    expect(screen.queryByRole('radiogroup', { name: 'Live data provider' })).toBeNull();
  });

  it('shows no choice with one provider, and a way back from one the server no longer has', async () => {
    const sys = system();
    const query = vi.fn(async () => ({ providers: [provider('ccxt')] }));
    mount(DataSettingsBody, 'dataProviderSettings', sys, query);
    await settle();
    expect(screen.queryByRole('radiogroup', { name: 'Live data provider' })).toBeNull();
    sys.connection.setFetch({ provider: 'gone' });
    flush();
    expect(document.querySelector('[data-pm-live-provider="gone"]')!.textContent).toContain('This server does not have it, so the pick is automatic.');
    fireEvent.click(screen.getByRole('radio', { name: 'Automatic' }));
    flush();
    expect(sys.connection.state.fetch.provider).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Live data provider' })).toBeNull();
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
