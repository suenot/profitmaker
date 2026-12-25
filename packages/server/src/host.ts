/**
 * A process of its own for JavaScript that the Rust server (server-rs) cannot
 * run. The Rust server starts it when somebody needs it and stops it when
 * nobody does. The Bun server (index.ts) does all of this itself and does not
 * use this file.
 *
 * The first argument names the role:
 * - `modules` (without an argument too): third-party modules, host/modules.ts.
 * - `exchanges`: exchanges through ccxt, host/exchanges.ts.
 * The roles never share a process: keys of exchange accounts go to `exchanges`,
 * where no code of a module runs.
 *
 * How the two talk:
 * - The parent writes one line to stdin: a random token. Every request must
 *   carry it in the header `x-pm-host-token`.
 * - When the host is ready, it prints `@profitmaker-host {"port":N}`, and later
 *   `@profitmaker-host {"changed":true}` when a module adds or removes a
 *   provider: the parent then reads `/host/state` again. Any other line of its
 *   output is a log line of the host or of a module.
 * - The end of stdin asks the host to stop. It also comes when the parent dies,
 *   so a host never outlives its server.
 * - The parent marks the calls that it makes itself, not on behalf of a caller,
 *   with `x-pm-host-operator`. `/host/state` answers only those.
 */

import type { HostRole } from './host/role';
import { HOST_OPERATOR_HEADER, HOST_TOKEN_HEADER } from './modules/requestIdentity';
import { secretsMatch } from './services/secretsMatch';

/** Starts a line of the output that is meant for the parent. */
export const PARENT_MARK = '@profitmaker-host ';
const tellParent = (what: { port: number | undefined } | { changed: true }) => console.log(`${PARENT_MARK}${JSON.stringify(what)}`);

/** How long the role may take to stop. The parent kills the host a little later. */
const STOP_WAIT_MS = 4_000;

/** Loads only what the role needs: a role that is not wanted costs memory. */
async function roleOf(name: string): Promise<HostRole> {
  if (name === 'modules') return (await import('./host/modules')).moduleRole();
  if (name === 'exchanges') return (await import('./host/exchanges')).exchangeRole();
  throw new Error(`no such role: ${name}`);
}

async function main(): Promise<void> {
  const role = await roleOf(process.argv[2] ?? 'modules');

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
      if (role.survives(err)) return;
      console.error(`[host] ${event}:`, err);
      process.exit(1);
    });
  }
  // Ctrl-C reaches the whole process group. The parent decides when the host stops.
  process.on('SIGINT', () => {});

  let ready = false;
  await role.start(() => {
    if (ready) tellParent({ changed: true });
  });
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // 255 seconds is the longest silence Bun allows; an event stream of a module sends more often.
    idleTimeout: 255,
    fetch(request, server) {
      if (!secretsMatch(request.headers.get(HOST_TOKEN_HEADER) ?? '', token)) {
        return Response.json({ error: 'this address belongs to a Profitmaker server' }, { status: 403 });
      }
      const byParent = request.headers.get(HOST_OPERATOR_HEADER) === '1';
      if (byParent && new URL(request.url).pathname === '/host/state') return Response.json(role.state());
      return role.handle(request, { byParent, keepOpen: () => server.timeout(request, 0) });
    },
  });
  ready = true;
  tellParent({ port: server.port });

  while (!(await stdin.read()).done);
  void server.stop();
  await Promise.race([role.stop(), Bun.sleep(STOP_WAIT_MS)]);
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
