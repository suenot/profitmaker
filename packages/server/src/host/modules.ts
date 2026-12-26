/**
 * The host role `modules`: the module routes of the server.
 *
 * The parent has signed the caller in. It names the caller in `x-pm-user-id`
 * and `x-pm-user-auth-id` and tells no role. The lifecycle routes answer only
 * calls that the parent makes itself.
 */

import { Elysia } from 'elysia';

import { moduleManager } from '../modules/manager';
import { recordRequestIdentity } from '../modules/requestIdentity';
import { createModuleRoutes } from '../routes/modules';
import type { HostRole } from './role';

export function moduleRole(): HostRole {
  const madeByParent = new WeakSet<Request>();
  const routes = new Elysia().use(
    createModuleRoutes((request, set) => {
      if (madeByParent.has(request)) return null;
      set.status = 403;
      return { error: 'operator credential required', details: 'the server makes this call itself' };
    }),
  );

  return {
    start: () => moduleManager.init(),
    handle(request, { byParent }) {
      if (byParent) madeByParent.add(request);
      const userId = request.headers.get('x-pm-user-id');
      if (userId) recordRequestIdentity(request, { userId, authUserId: request.headers.get('x-pm-user-auth-id'), roles: null });
      return routes.handle(request);
    },
    state: () => ({
      modules: moduleManager.list().map((m) => ({ ...m, dir: moduleManager.dirOf(m.id) })),
      jobs: moduleManager.liveJobs(),
    }),
    survives(error) {
      const id = moduleManager.blame(error);
      if (id === null) return false;
      console.error(`[modules] ${id} stopped after an error it did not catch:`, error);
      return true;
    },
    stop: () => moduleManager.close(),
  };
}
