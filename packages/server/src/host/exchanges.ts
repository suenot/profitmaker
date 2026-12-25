/**
 * The host role `exchanges`: ccxt, for the exchanges the Rust server has no
 * connector for. `POST /exchanges/<method>` calls one method of the ccxt
 * provider (./providerCalls.ts).
 */

import ccxt from 'ccxt';

import { fromServerFactory } from '../market/adapter';
import type { MarketProvider } from '../market/provider';
import { ccxtProviderFactory } from '../providers/ccxtProvider';
import { cleanupCache } from '../services/ccxtCache';
import { ProviderCalls } from './providerCalls';
import type { HostRole } from './role';

const PATH = '/exchanges/';
const CLEANUP_EVERY_MS = 10 * 60_000;

export function exchangeRole(
  provider: MarketProvider = fromServerFactory(ccxtProviderFactory, { kind: 'builtin', allExchanges: () => ccxt.exchanges }),
): HostRole {
  const calls = new ProviderCalls(() => provider);
  let cleanup: ReturnType<typeof setInterval> | undefined;

  return {
    async start() {
      cleanup = setInterval(cleanupCache, CLEANUP_EVERY_MS);
    },
    handle(request, { keepOpen }) {
      const path = new URL(request.url).pathname;
      return calls.answer(path.startsWith(PATH) ? path.slice(PATH.length) : '', request, keepOpen);
    },
    state: () => ({ modules: [], providers: [], jobs: 0 }),
    survives(error) {
      // ccxt leaves promises of a closed socket behind. Ending here would lose the orders that are on their way.
      // The text of an error may hold a signed address, so only its kind is told.
      console.error(`[exchanges] nobody caught an error: ${error instanceof Error ? error.constructor.name : typeof error}`);
      return true;
    },
    async stop() {
      clearInterval(cleanup);
      await calls.stop();
    },
  };
}
