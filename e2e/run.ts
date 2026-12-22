/**
 * E2E runner for the Profitmaker web client.
 *
 *   bun run e2e                 run every scenario and compare with e2e/reference/
 *   bun run e2e:update          run every scenario and write the result as the reference
 *   bun run e2e -- serve        start the stack and keep it up, to write scenarios against
 *   bun run e2e -- setup        create e2e/.venv with Camoucat, the Camoufox browser (needs the internet once)
 *   bun run e2e -- perf         window gestures on both clients, side by side (e2e/out/perf.json)
 *   bun run e2e -- agent        the agent column of a local install, with a stand-in for the agent host
 *
 * Flags: --client react|web (the client under test: the React client, the
 * default, or the SolidJS client; both are compared with the same reference,
 * which only the React client writes until the cutover), --only a,b
 * (scenarios by name), --keep (keep the temp dir),
 * --for <s> (serve: stop after s seconds, default 1800), --sqlite (store in a
 * SQLite file, as the local install does, instead of Postgres).
 *
 * Everything runs on 127.0.0.1: a throwaway Postgres (or SQLite file), an auth stub, the
 * server in demo mode with a frozen clock and Camoufox headless. A blocking
 * proxy answers any request meant for the internet with 403 and logs it.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { E2E_ACCOUNTS, startAuthStub } from './lib/authStub';
import { startAgentHost } from './lib/agentHost';
import { startBlockingProxy } from './lib/blockingProxy';
import { buildClient, type Client } from './lib/build';
import { startPostgres } from './lib/postgres';
import { baseEnv, reapNaming, run, stopOnAbort } from './lib/proc';
import { DEMO_NOW, startLocalServer, startServer } from './lib/server';

const E2E_DIR = import.meta.dir;
const REPO = resolve(E2E_DIR, '..');
const REFERENCE_DIR = join(E2E_DIR, 'reference');
const OUT_DIR = join(E2E_DIR, 'out');
const VENV_PYTHON = join(E2E_DIR, '.venv/bin/python');

interface Args {
  command: 'run' | 'serve' | 'setup' | 'perf' | 'agent';
  update: boolean;
  keep: boolean;
  only: string | null;
  serveSeconds: number;
  sqlite: boolean;
  client: Client;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: 'run', update: false, keep: false, only: null, serveSeconds: 1800, sqlite: false, client: 'react' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue; // `bun run e2e -- <args>` can pass the separator through
    if (arg === 'run' || arg === 'serve' || arg === 'setup' || arg === 'perf' || arg === 'agent') args.command = arg;
    else if (arg === '--update') args.update = true;
    else if (arg === '--keep') args.keep = true;
    else if (arg === '--sqlite') args.sqlite = true;
    else if (arg === '--only') args.only = argv[++i] ?? null;
    else if (arg === '--for') args.serveSeconds = Number(argv[++i]);
    else if (arg === '--client') {
      const client = argv[++i];
      if (client !== 'react' && client !== 'web') throw new Error('--client takes react or web');
      args.client = client;
    }
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isFinite(args.serveSeconds) || args.serveSeconds <= 0) throw new Error('--for takes seconds > 0');
  // The reference is what the SolidJS client has to match; it cannot write it.
  if (args.update && args.client !== 'react') throw new Error('--update writes the reference from the React client only (until the cutover)');
  return args;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A random value for a throwaway secret of this run; never printed. */
function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url');
}

function pythonPath(): string {
  const python = Bun.env.E2E_PYTHON || VENV_PYTHON;
  if (!existsSync(python)) {
    throw new Error(`no Python with Camoucat at ${python}: run \`bun run e2e -- setup\` or set E2E_PYTHON`);
  }
  return python;
}

async function setup(signal: AbortSignal) {
  const python = Bun.which('python3.12') ?? Bun.which('python3');
  if (!python) throw new Error('python3 (3.10 or newer) not found on PATH');
  const env = baseEnv();
  if (!existsSync(VENV_PYTHON)) await run([python, '-m', 'venv', join(E2E_DIR, '.venv')], { env, label: 'python -m venv', signal });
  await run([VENV_PYTHON, '-m', 'pip', 'install', '--quiet', '-r', join(E2E_DIR, 'requirements.txt')], { env, label: 'pip install', signal });
  await run([VENV_PYTHON, '-I', '-m', 'camoucat', 'fetch'], { env, label: 'camoucat fetch', signal });
  console.log(`e2e: ready, ${VENV_PYTHON}`);
}

async function migrate(databaseUrl: string) {
  const { drizzle } = await import('drizzle-orm/postgres-js');
  const { migrate: apply } = await import('drizzle-orm/postgres-js/migrator');
  const { default: postgres } = await import('postgres');
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    await apply(drizzle(sql), { migrationsFolder: join(REPO, 'packages/server/drizzle') });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Env of the Python child: no telemetry, any HTTP call it makes goes to the blocking proxy, temp files go to `tmp`. */
function pythonEnv(proxyPort: number, tmp: string): Record<string, string> {
  const proxy = `http://127.0.0.1:${proxyPort}`;
  return {
    ...baseEnv(),
    // The browser's profile and artifacts dirs: inside the run's temp dir, so
    // the teardown removes them even when the browser was killed.
    TMPDIR: tmp,
    PYTHONDONTWRITEBYTECODE: '1',
    DO_NOT_TRACK: '1',
    CAMOUCAT_TELEMETRY: '0',
    CAMOUFOX_TELEMETRY: '0',
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
}

interface PerfResult {
  frames: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
  over20: number;
  frameStyleWrites: number;
  frameOtherWrites: number;
  bodyWrites: number;
  otherWrites: number;
  wallMs: number;
}

/**
 * The window gestures of the perf-drag scenario on both clients, one after
 * the other on this machine, each signed in as its own user. Writes
 * e2e/out/perf.json and fails when the SolidJS client's frames are slower
 * than the React client's (p95 more than 2 ms longer, or more frames over 20 ms).
 */
async function perf(opts: {
  python: string;
  root: string;
  serverUrl: string;
  client: Client;
  databaseUrl: string;
  authUrl: string;
  internalSecret: string;
  proxyPort: number;
  cleanup: Array<() => unknown>;
  stop: AbortSignal;
}) {
  const browserTmp = join(opts.root, 'tmp');
  mkdirSync(browserTmp);
  opts.cleanup.push(() => reapNaming(browserTmp));
  const results = {} as Record<Client, Record<string, PerfResult>>;
  for (const client of ['react', 'web'] as const) {
    let url = opts.serverUrl;
    if (client !== opts.client) {
      const sub = join(opts.root, client);
      mkdirSync(sub);
      const staticDir = await buildClient({ repo: REPO, root: sub, authUrl: opts.authUrl, client, signal: opts.stop });
      const server = await startServer({
        repo: REPO, root: sub, databaseUrl: opts.databaseUrl, authUrl: opts.authUrl, internalSecret: opts.internalSecret,
        apiToken: randomToken(), staticDir, proxyPort: opts.proxyPort, signal: opts.stop,
      });
      opts.cleanup.push(() => server.stop());
      url = server.url;
    }
    const out = join(OUT_DIR, `perf-${client}`);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const browser = stopOnAbort(
      Bun.spawn(
        [opts.python, '-I', join(E2E_DIR, 'browser/run.py'), '--base', url, '--proxy', String(opts.proxyPort), '--out', out, '--demo-now', DEMO_NOW, '--client', client, '--only', 'perf-drag'],
        { env: pythonEnv(opts.proxyPort, browserTmp), stdout: 'inherit', stderr: 'inherit' },
      ),
      opts.stop,
    );
    const code = await browser.exited;
    opts.stop.throwIfAborted();
    if (code !== 0) throw new Error(`the perf scenario failed on the ${client} client; see ${out}`);
    const report = JSON.parse(readFileSync(join(out, 'browser.json'), 'utf8')) as { scenarios: Record<string, { notes?: { perf?: Record<string, PerfResult> } }> };
    results[client] = report.scenarios['perf-drag']?.notes?.perf ?? {};
  }
  writeFileSync(join(OUT_DIR, 'perf.json'), JSON.stringify(results, null, 2) + '\n');
  const worse: string[] = [];
  for (const gesture of Object.keys(results.react)) {
    const r = results.react[gesture]!;
    const w = results.web[gesture];
    if (!w) {
      worse.push(`${gesture}: no result on the web client`);
      continue;
    }
    for (const [client, m] of [['react', r], ['web', w]] as const) {
      console.log(
        `e2e perf: ${gesture.padEnd(6)} ${client.padEnd(5)} frames ${m.frames}, p50 ${m.p50} ms, p95 ${m.p95} ms, max ${m.max} ms, over 20 ms ${m.over20}; ` +
          `frame style writes ${m.frameStyleWrites}, body writes ${m.bodyWrites}, other writes ${m.otherWrites}; ${m.wallMs} ms`,
      );
    }
    if ((w.p95 ?? 0) > (r.p95 ?? 0) + 2) worse.push(`${gesture}: p95 ${w.p95} ms against ${r.p95} ms`);
    if (w.over20 > r.over20 + 1) worse.push(`${gesture}: ${w.over20} frames over 20 ms against ${r.over20}`);
  }
  if (worse.length) throw new Error(`the SolidJS client is slower: ${worse.join('; ')} (e2e/out/perf.json)`);
  console.log('e2e perf: the SolidJS client is not slower than the React client (e2e/out/perf.json)');
}

/**
 * The agent column (#310) as a local install has it: the SolidJS client, a
 * server in local mode with a page token and a paper account, and a stand-in
 * for the agent host. Nothing is compared with the reference, which has no
 * such column: the scenario checks what it does and leaves screenshots.
 */
async function agent(opts: { python: string; root: string; proxyPort: number; cleanup: Array<() => unknown>; stop: AbortSignal }) {
  const { root, stop } = opts;
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  // 64 characters: browser/run.py takes a run of 40 or more for a secret and leaves it out of the report.
  const pageToken = randomToken() + randomToken();
  const staticDir = await buildClient({ repo: REPO, root, client: 'web', signal: stop });
  const server = await startLocalServer({ repo: REPO, root, home, pageToken, apiToken: randomToken(), staticDir, proxyPort: opts.proxyPort, signal: stop });
  opts.cleanup.push(() => server.stop());
  stop.throwIfAborted();

  // Demo keys: the server keeps them in memory and trades on paper.
  const made = await fetch(`${server.url}/api/v2/commands/accounts.create`, {
    method: 'POST',
    headers: { authorization: `Bearer ${pageToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'keychain', exchange: 'binance', label: 'paper', api_key: randomToken(), secret: randomToken(), read_only: false }),
  });
  if (!made.ok) throw new Error(`no paper account: the server answered ${made.status} ${await made.text()}`);
  const host = startAgentHost({ home, serverUrl: server.url });
  opts.cleanup.push(() => host.stop());
  console.log(`e2e: local stack up: ${server.url}, agent host ${host.url}`);

  const out = join(OUT_DIR, 'agent');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const browserTmp = join(root, 'tmp');
  mkdirSync(browserTmp);
  opts.cleanup.push(() => reapNaming(browserTmp));
  const browser = stopOnAbort(
    Bun.spawn(
      [opts.python, '-I', join(E2E_DIR, 'browser/run.py'), '--base', server.url, '--proxy', String(opts.proxyPort), '--out', out, '--demo-now', DEMO_NOW, '--client', 'web', '--only', 'agent'],
      // In the environment, not in argv, where every user of the machine reads it.
      { env: { ...pythonEnv(opts.proxyPort, browserTmp), E2E_PAGE_TOKEN: pageToken }, stdout: 'inherit', stderr: 'inherit' },
    ),
    stop,
  );
  const code = await browser.exited;
  stop.throwIfAborted();
  if (code !== 0) throw new Error(`the agent scenario failed (exit ${code}); see ${out}`);
  console.log(`e2e agent: passed; screenshots in ${join(out, 'agent')}`);
}

async function main(stop: AbortSignal) {
  const args = parseArgs(Bun.argv.slice(2));
  if (args.command === 'setup') return setup(stop);
  const python = args.command === 'serve' ? null : pythonPath();

  const root = mkdtempSync(join(tmpdir(), 'pm-e2e-'));
  // The teardown, run in reverse order by the finally block below and only
  // there: by then every step in flight has stopped or finished, so nothing
  // it started can miss the teardown.
  const cleanup: Array<() => unknown> = [];
  let failed = false;
  try {
    const proxy = startBlockingProxy();
    cleanup.push(() => proxy.stop());
    if (args.command === 'agent') {
      await agent({ python: python!, root, proxyPort: proxy.port, cleanup, stop });
      return;
    }
    const internalSecret = randomToken();
    // The SolidJS client runs with the separate key service, which gives keys only
    // on the user's sign-in; the React client with the auth service's own route.
    const keyServiceSecret = args.client === 'web' ? randomToken() : undefined;
    const auth = await startAuthStub({ internalSecret, keyServiceSecret });
    cleanup.push(() => auth.stop());
    stop.throwIfAborted();

    const started = Date.now();
    // Wait for both even when one fails: a pg_ctl start in flight has to
    // finish before the teardown stops the server it started.
    // SQLite: the server creates and migrates the file itself at start.
    const [pgResult, buildResult] = await Promise.allSettled([
      args.sqlite
        ? Promise.resolve({ url: `file:${join(root, 'profitmaker.sqlite')}` })
        : startPostgres(root, { env: baseEnv(), signal: stop, onStop: (stopPg) => cleanup.push(stopPg) }).then(async (pg) => {
            stop.throwIfAborted();
            await migrate(pg.url);
            return pg;
          }),
      buildClient({ repo: REPO, root, authUrl: auth.url, client: args.client, signal: stop }),
    ]);
    stop.throwIfAborted();
    if (buildResult.status === 'rejected' || pgResult.status === 'rejected') {
      const errors = [buildResult, pgResult].flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
      for (const extra of errors.slice(1)) console.error(`e2e: also failed: ${errorText(extra)}`);
      throw errors[0];
    }
    const pg = pgResult.value;
    const staticDir = buildResult.value;
    const server = await startServer({
      repo: REPO,
      root,
      databaseUrl: pg.url,
      authUrl: auth.url,
      internalSecret,
      keyServiceSecret,
      apiToken: randomToken(),
      staticDir,
      proxyPort: proxy.port,
      signal: stop,
    });
    cleanup.push(() => server.stop());
    stop.throwIfAborted();
    console.log(`e2e: stack up in ${((Date.now() - started) / 1000).toFixed(1)} s: ${server.url} (${args.client} client, demo clock ${DEMO_NOW})`);

    if (args.command === 'serve') {
      console.log(`e2e: serving for ${args.serveSeconds} s; proxy port ${proxy.port}; temp ${root}`);
      await sleep(args.serveSeconds * 1000, undefined, { signal: stop }).catch(() => {});
      return;
    }

    if (args.command === 'perf') {
      await perf({ python: python!, root, serverUrl: server.url, client: args.client, databaseUrl: pg.url, authUrl: auth.url, internalSecret, proxyPort: proxy.port, cleanup, stop });
      return;
    }

    const outDir = join(OUT_DIR, args.client);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const browserTmp = join(root, 'tmp');
    mkdirSync(browserTmp);
    cleanup.push(() => reapNaming(browserTmp));
    const browser = stopOnAbort(
      Bun.spawn(
        [
          python!,
          '-I',
          join(E2E_DIR, 'browser/run.py'),
          '--base', server.url,
          '--proxy', String(proxy.port),
          '--out', outDir,
          '--demo-now', DEMO_NOW,
          '--client', args.client,
          ...(args.only ? ['--only', args.only] : []),
        ],
        { env: pythonEnv(proxy.port, browserTmp), stdout: 'inherit', stderr: 'inherit' },
      ),
      stop,
    );
    const browserCode = await browser.exited;
    stop.throwIfAborted();

    let compareCode: number | null = null;
    if (browserCode === 0) {
      const compareArgs = args.update ? ['--update'] : [];
      // The SolidJS client's deliberate differences from the React reference.
      if (args.client === 'web') compareArgs.push('--allow', join(E2E_DIR, 'web-differences.json'));
      const compare = stopOnAbort(
        Bun.spawn(
          [python!, '-I', join(E2E_DIR, 'browser/compare.py'), '--reference', REFERENCE_DIR, '--actual', outDir, ...compareArgs],
          { env: pythonEnv(proxy.port, browserTmp), stdout: 'inherit', stderr: 'inherit' },
        ),
        stop,
      );
      compareCode = await compare.exited;
      stop.throwIfAborted();
    }

    const report = {
      demoNow: DEMO_NOW,
      accounts: E2E_ACCOUNTS.map((a) => a.label),
      authStubCalls: auth.calls,
      blockedByProxy: proxy.seen,
      browserExit: browserCode,
      compareExit: compareCode,
    };
    writeFileSync(join(outDir, 'run.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(`e2e: proxy blocked ${proxy.seen.length} request(s)${proxy.seen.length ? ': ' + [...new Set(proxy.seen)].join(' | ') : ''}`);
    if (browserCode !== 0) throw new Error(`browser scenarios failed (exit ${browserCode}); see ${outDir}`);
    if (compareCode !== 0) throw new Error(`screenshots or geometry differ from e2e/reference (exit ${compareCode}); see ${outDir}`);
    console.log(args.update ? 'e2e: reference updated' : 'e2e: all scenarios match the reference');
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    let clean = true;
    for (const step of cleanup.reverse()) {
      await Promise.resolve()
        .then(step)
        .catch((error) => {
          clean = false;
          console.error(`e2e: cleanup: ${errorText(error)}`);
        });
    }
    // A failed step can leave a process that still uses the temp dir: keep it then.
    if (args.keep || !clean) console.log(`e2e: temp dir kept: ${root}`);
    else {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch (error) {
        clean = false;
        console.error(`e2e: cleanup: ${errorText(error)}`);
      }
    }
    // A run that passed fails when its teardown did not finish. When the run
    // already failed, its first error stays the one reported.
    // oxlint-disable-next-line no-unsafe-finally -- a passed run must fail when its teardown did not finish
    if (!clean && !failed) throw new Error('the teardown did not finish; see the "e2e: cleanup" lines above');
  }
}

// A signal stops the run: the steps in flight stop or finish, main() unwinds
// and its finally block tears the stack down. A second signal changes nothing.
const stopRun = new AbortController();
const exitCodes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => stopRun.abort(signal));
}
const failure = await main(stopRun.signal).then(
  () => null,
  (error: unknown) => ({ error }),
);
if (stopRun.signal.aborted) {
  // After a signal the error, if any, is the stop itself or a step it cut short.
  const signal = stopRun.signal.reason as keyof typeof exitCodes;
  console.error(`e2e: stopped by ${signal}`);
  process.exit(exitCodes[signal]);
}
if (failure) {
  console.error(errorText(failure.error));
  process.exit(1);
}
