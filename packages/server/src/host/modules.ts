/**
 * The host role `modules`: the module routes of the server, and the providers
 * that modules register.
 *
 * The parent has signed the caller in. It names the caller in `x-pm-user-id`
 * and `x-pm-user-auth-id` and tells no role. The lifecycle routes and
 * `POST /providers/<method>` (./providerCalls.ts) answer only calls that the
 * parent makes itself.
 */

import { Elysia } from 'elysia';

import { ContractError } from '../market/errors';
import { registeredProviders } from '../market/registered';
import { moduleManager } from '../modules/manager';
import { recordRequestIdentity } from '../modules/requestIdentity';
import { providerRegistry } from '../providers/registry';
import { createModuleRoutes } from '../routes/modules';
import { ProviderCalls } from './providerCalls';
import type { HostRole } from './role';

const PROVIDERS_PATH = '/providers/';
/** How long the modules stay for the answers that are on their way. */
const ANSWERS_WAIT_MS = 2_000;

/** A module lists the exchanges of its provider, so nobody asks for all of them. */
const providers = () => registeredProviders(() => []);

export function moduleRole(): HostRole {
  const madeByParent = new WeakSet<Request>();
  const routes = new Elysia().use(
    createModuleRoutes((request, set) => {
      if (madeByParent.has(request)) return null;
      set.status = 403;
      return { error: 'operator credential required', details: 'the server makes this call itself' };
    }),
  );
  const calls = new ProviderCalls((id, moduleId) => {
    // The id alone is not enough: another module may have taken it, and the request may carry keys.
    const provider = providers().find((p) => p.id === id && p.moduleId === moduleId);
    if (!provider) throw ContractError.of('NO_PROVIDER', `provider ${String(id)} is not registered`);
    return provider;
  });

  return {
    start(changed) {
      providerRegistry.onChange = changed;
      return moduleManager.init();
    },
    handle(request, { byParent, keepOpen }) {
      if (byParent) {
        const path = new URL(request.url).pathname;
        if (path.startsWith(PROVIDERS_PATH)) return calls.answer(path.slice(PROVIDERS_PATH.length), request, keepOpen);
        madeByParent.add(request);
      }
      const userId = request.headers.get('x-pm-user-id');
      if (userId) recordRequestIdentity(request, { userId, authUserId: request.headers.get('x-pm-user-auth-id'), roles: null });
      return routes.handle(request);
    },
    state: () => ({
      modules: moduleManager.list().map((m) => ({ ...m, dir: moduleManager.dirOf(m.id) })),
      providers: providers().map((p) => ({
        id: p.id,
        display_name: p.displayName,
        module_id: p.moduleId,
        priority: p.priority,
        capabilities: p.capabilities(),
      })),
      jobs: moduleManager.liveJobs(),
    }),
    survives(error) {
      const id = moduleManager.blame(error);
      if (id === null) return false;
      console.error(`[modules] ${id} stopped after an error it did not catch:`, error);
      return true;
    },
    async stop() {
      await Promise.race([calls.stop(), new Promise((resolve) => setTimeout(resolve, ANSWERS_WAIT_MS))]);
      await moduleManager.close();
    },
  };
}
