/**
 * The module host: third-party modules in a process of their own.
 *
 * The Rust server (server-rs) cannot run JavaScript, so it starts this process
 * when somebody needs a module and stops it when nobody does. The Bun server
 * (index.ts) runs modules itself and does not use this file.
 *
 * How the two talk:
 * - The parent writes one line to stdin: a random token. Every request must
 *   carry it in the header `x-pm-host-token`.
 * - When the modules are up, the host prints `@profitmaker-host {"port":N}`.
 *   Any other line of its output is a log line of the host or of a module.
 * - The end of stdin asks the host to stop. It also comes when the parent dies,
 *   so a host never outlives its server.
 *
 * The host serves the module routes of the server. The parent has signed the
 * caller in; it names the caller in `x-pm-user-id` and `x-pm-user-auth-id` and
 * tells no role. The lifecycle routes and `/host/state` answer only calls that
 * the parent makes itself, marked with `x-pm-host-operator`.
 */

import { Elysia } from 'elysia';

import { moduleManager } from './modules/manager';
import { HOST_OPERATOR_HEADER, HOST_TOKEN_HEADER, recordRequestIdentity } from './modules/requestIdentity';
import { createModuleRoutes, secretsMatch } from './routes/modules';

/** Starts the one line of the output that is meant for the parent. */
export const READY_MARK = '@profitmaker-host ';

/** How long the modules may take to stop. The parent kills the host a little later. */
const STOP_WAIT_MS = 4_000;

const byOperator = (request: Request) => request.headers.get(HOST_OPERATOR_HEADER) === '1';

const routes = new Elysia().use(
  createModuleRoutes((request, set) => {
    if (byOperator(request)) return null;
    set.status = 403;
    return { error: 'operator credential required', details: 'the server makes this call itself' };
  }),
);

/** What the parent keeps of the modules while the host does not run. */
function state() {
  return {
    modules: moduleManager.list().map((m) => ({ ...m, dir: moduleManager.dirOf(m.id) })),
    jobs: moduleManager.liveJobs(),
  };
}

/** Answer one request of the parent. */
export function hostFetch(token: string): (request: Request) => Response | Promise<Response> {
  return (request) => {
    if (!secretsMatch(request.headers.get(HOST_TOKEN_HEADER) ?? '', token)) {
      return Response.json({ error: 'this address belongs to a Profitmaker server' }, { status: 403 });
    }
    if (byOperator(request) && new URL(request.url).pathname === '/host/state') return Response.json(state());
    const userId = request.headers.get('x-pm-user-id');
    if (userId) recordRequestIdentity(request, { userId, authUserId: request.headers.get('x-pm-user-auth-id'), roles: null });
    return routes.handle(request);
  };
}

async function main(): Promise<void> {
  const stdin = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let token = '';
  while (!token.includes('\n')) {
    const { done, value } = await stdin.read();
    if (done) return;
    token += decoder.decode(value, { stream: true });
  }
  token = token.slice(0, token.indexOf('\n')).trim();
  if (token.length < 32) throw new Error('the first line of stdin must be the token of the host');

  for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
    process.on(event, (err: unknown) => {
      const id = moduleManager.blame(err);
      console.error(id ? `[modules] ${id} stopped after an error it did not catch:` : `[host] ${event}:`, err);
      if (id === null) process.exit(1);
    });
  }
  // Ctrl-C reaches the whole process group. The parent decides when the host stops.
  process.on('SIGINT', () => {});

  await moduleManager.init();
  // 255 seconds is the longest silence Bun allows; an event stream of a module sends more often.
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 255, fetch: hostFetch(token) });
  console.log(`${READY_MARK}${JSON.stringify({ port: server.port })}`);

  while (!(await stdin.read()).done);
  void server.stop();
  await Promise.race([moduleManager.close(), Bun.sleep(STOP_WAIT_MS)]);
}

if (import.meta.main) {
  main().then(
    () => process.exit(0),
    (err) => {
      console.error('[host] cannot start:', err);
      process.exit(1);
    },
  );
}
