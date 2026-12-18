import { frozenClock, parseClockSetting, realClock, type DemoClock } from '@profitmaker/demo-exchange';
import { providerRegistry } from './registry';
import { ccxtProviderFactory } from './ccxtProvider';
import { createDemoProviderFactory, DEMO_PROVIDER_ID } from './demoProvider';

export { providerRegistry } from './registry';
export type { ServerProviderRegistry } from './registry';
export { ccxtProviderFactory } from './ccxtProvider';
export { createDemoProviderFactory, DEMO_PROVIDER_ID } from './demoProvider';

type Env = Record<string, string | undefined>;

const MAX_DEMO_SEED = 4_294_967_295;

/**
 * `PROFITMAKER_DEMO=1` (or `true`) runs the server on the invented demo market
 * with paper accounts only (#201): ccxt is not registered, so no request reaches
 * a real exchange.
 */
export function isDemoMode(env: Env = process.env): boolean {
  const value = env.PROFITMAKER_DEMO?.trim().toLowerCase();
  return value === '1' || value === 'true';
}

export interface DemoSettings {
  clock: DemoClock;
  seed?: number;
}

/**
 * Demo venue settings: `PROFITMAKER_DEMO_NOW` (ISO time or integer µs) freezes
 * the clock so every answer repeats, `PROFITMAKER_DEMO_SEED` picks another
 * invented market. A bad value throws, so a typo stops the start.
 */
export function readDemoSettings(env: Env = process.env): DemoSettings {
  let atUs: number | null;
  try {
    atUs = parseClockSetting(env.PROFITMAKER_DEMO_NOW);
  } catch (error) {
    throw new RangeError(`PROFITMAKER_DEMO_NOW: ${error instanceof Error ? error.message : String(error)}`);
  }
  const settings: DemoSettings = { clock: atUs === null ? realClock() : frozenClock(atUs) };
  const seed = env.PROFITMAKER_DEMO_SEED?.trim();
  if (seed) {
    const value = Number(seed);
    if (!/^\d+$/.test(seed) || value > MAX_DEMO_SEED) {
      throw new RangeError(`PROFITMAKER_DEMO_SEED: not an integer from 0 to ${MAX_DEMO_SEED}: ${seed}`);
    }
    settings.seed = value;
  }
  return settings;
}

/** Built-in providers: `demo` alone in demo mode, `ccxt` otherwise. */
export function registerBuiltinProviders(env: Env = process.env): void {
  if (isDemoMode(env)) {
    if (!providerRegistry.has(DEMO_PROVIDER_ID)) {
      providerRegistry.register(createDemoProviderFactory(readDemoSettings(env)));
    }
    return;
  }
  if (!providerRegistry.has(ccxtProviderFactory.id)) {
    providerRegistry.register(ccxtProviderFactory);
  }
}
