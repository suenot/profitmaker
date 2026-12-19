import { afterEach, describe, expect, it } from 'vitest';
import { US_PER_MS } from '@profitmaker/demo-exchange';
import { DEMO_PROVIDER_ID, isDemoMode, providerRegistry, readDemoSettings, registerBuiltinProviders } from './index';

/** Demo mode switches and the built-in provider set (#201). */

const T0 = Date.parse('2026-06-01T12:00:00Z') * US_PER_MS;

describe('isDemoMode', () => {
  it.each([
    ['1', true], ['true', true], [' TRUE ', true], ['True', true], ['yes', true], ['On', true],
    ['0', false], ['false', false], ['no', false], ['OFF', false], ['', false], ['  ', false], [undefined, false],
  ])('PROFITMAKER_DEMO=%j is %s', (value, expected) => {
    expect(isDemoMode({ PROFITMAKER_DEMO: value })).toBe(expected);
  });

  it.each(['2', 'ture', 'demo', 'enabled'])('PROFITMAKER_DEMO=%j stops the start', (value) => {
    expect(() => isDemoMode({ PROFITMAKER_DEMO: value })).toThrow(RangeError);
    expect(() => registerBuiltinProviders({ PROFITMAKER_DEMO: value })).toThrow(/PROFITMAKER_DEMO/);
  });
});

describe('readDemoSettings', () => {
  it('runs on the real clock and the default seed by default', () => {
    const settings = readDemoSettings({});
    expect(settings.seed).toBeUndefined();
    expect(settings.clock.frozen).toBe(false);
    expect(Math.abs(settings.clock.nowUs() - Date.now() * US_PER_MS)).toBeLessThan(60_000_000);
  });

  it('freezes the clock at an ISO time or an integer µs time', () => {
    const iso = readDemoSettings({ PROFITMAKER_DEMO_NOW: '2026-06-01T12:00:00Z' });
    expect(iso.clock.frozen).toBe(true);
    expect(iso.clock.nowUs()).toBe(T0);
    expect(readDemoSettings({ PROFITMAKER_DEMO_NOW: String(T0) }).clock.nowUs()).toBe(T0);
  });

  it('reads a seed from 0 to 2^32 - 1', () => {
    expect(readDemoSettings({ PROFITMAKER_DEMO_SEED: '0' }).seed).toBe(0);
    expect(readDemoSettings({ PROFITMAKER_DEMO_SEED: ' 4294967295 ' }).seed).toBe(4_294_967_295);
    expect(readDemoSettings({ PROFITMAKER_DEMO_SEED: '' }).seed).toBeUndefined();
  });

  it.each([
    [{ PROFITMAKER_DEMO_NOW: 'yesterday' }, /^PROFITMAKER_DEMO_NOW: /],
    [{ PROFITMAKER_DEMO_NOW: '-5' }, /^PROFITMAKER_DEMO_NOW: /],
    [{ PROFITMAKER_DEMO_NOW: '2026-06-01 12:00' }, /^PROFITMAKER_DEMO_NOW: not an ISO 8601 time with a zone/],
    [{ PROFITMAKER_DEMO_SEED: '4294967296' }, /^PROFITMAKER_DEMO_SEED: not an integer from 0 to 4294967295: 4294967296$/],
    [{ PROFITMAKER_DEMO_SEED: '-1' }, /^PROFITMAKER_DEMO_SEED: /],
    [{ PROFITMAKER_DEMO_SEED: '1.5' }, /^PROFITMAKER_DEMO_SEED: /],
    [{ PROFITMAKER_DEMO_SEED: '0x10' }, /^PROFITMAKER_DEMO_SEED: /],
  ])('stops the start on %j', (env, message) => {
    expect(() => readDemoSettings(env)).toThrow(RangeError);
    expect(() => readDemoSettings(env)).toThrow(message);
  });
});

describe('registerBuiltinProviders', () => {
  afterEach(() => {
    providerRegistry.unregister(DEMO_PROVIDER_ID);
    providerRegistry.unregister('ccxt');
  });

  it('registers only the demo provider in demo mode', async () => {
    registerBuiltinProviders({ PROFITMAKER_DEMO: '1', PROFITMAKER_DEMO_NOW: '2026-06-01T12:00:00Z' });
    expect(providerRegistry.has(DEMO_PROVIDER_ID)).toBe(true);
    expect(providerRegistry.has('ccxt')).toBe(false);
    const { providerId, instance } = await providerRegistry.resolve({ exchangeId: 'binance' });
    expect(providerId).toBe(DEMO_PROVIDER_ID);
    expect(((await instance.fetchTicker('BTC/USDT')) as { timestamp: number }).timestamp).toBe(T0 / US_PER_MS);
  });

  it('registers ccxt outside demo mode', () => {
    registerBuiltinProviders({});
    expect(providerRegistry.has('ccxt')).toBe(true);
    expect(providerRegistry.has(DEMO_PROVIDER_ID)).toBe(false);
  });

  it('registers nothing when a demo setting is bad', () => {
    expect(() => registerBuiltinProviders({ PROFITMAKER_DEMO: 'true', PROFITMAKER_DEMO_SEED: 'abc' })).toThrow(RangeError);
    expect(providerRegistry.has(DEMO_PROVIDER_ID)).toBe(false);
    expect(providerRegistry.has('ccxt')).toBe(false);
  });
});
