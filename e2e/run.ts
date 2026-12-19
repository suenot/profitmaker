/**
 * E2E runner for the Profitmaker web client.
 *
 *   bun run e2e                 run every scenario and compare with e2e/reference/
 *   bun run e2e:update          run every scenario and write the result as the reference
 *   bun run e2e -- serve        start the stack and keep it up, to write scenarios against
 *   bun run e2e -- setup        create e2e/.venv with Camoucat, the Camoufox browser (needs the internet once)
 *
 * Flags: --only a,b (scenarios by name), --keep (keep the temp dir),
 * --for <s> (serve: stop after s seconds, default 1800).
 *
 * Everything runs on 127.0.0.1: a throwaway Postgres, an auth stub, the
 * server in demo mode with a frozen clock and Camoufox headless. A blocking
 * proxy answers any request meant for the internet with 403 and logs it.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { E2E_ACCOUNTS, startAuthStub } from './lib/authStub';
import { startBlockingProxy } from './lib/blockingProxy';
import { buildClient } from './lib/build';
import { startPostgres } from './lib/postgres';
import { baseEnv, run, stopChild } from './lib/proc';
import { DEMO_NOW, startServer } from './lib/server';

const E2E_DIR = import.meta.dir;
const REPO = resolve(E2E_DIR, '..');
const REFERENCE_DIR = join(E2E_DIR, 'reference');
const OUT_DIR = join(E2E_DIR, 'out');
const VENV_PYTHON = join(E2E_DIR, '.venv/bin/python');

interface Args {
  command: 'run' | 'serve' | 'setup';
  update: boolean;
  keep: boolean;
  only: string | null;
  serveSeconds: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: 'run', update: false, keep: false, only: null, serveSeconds: 1800 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue; // `bun run e2e -- <args>` can pass the separator through
    if (arg === 'run' || arg === 'serve' || arg === 'setup') args.command = arg;
    else if (arg === '--update') args.update = true;
    else if (arg === '--keep') args.keep = true;
    else if (arg === '--only') args.only = argv[++i] ?? null;
    else if (arg === '--for') args.serveSeconds = Number(argv[++i]);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isFinite(args.serveSeconds) || args.serveSeconds <= 0) throw new Error('--for takes seconds > 0');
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

async function setup() {
  const python = Bun.which('python3.12') ?? Bun.which('python3');
  if (!python) throw new Error('python3 (3.10 or newer) not found on PATH');
  const env = baseEnv();
  if (!existsSync(VENV_PYTHON)) await run([python, '-m', 'venv', join(E2E_DIR, '.venv')], { env, label: 'python -m venv' });
  await run([VENV_PYTHON, '-m', 'pip', 'install', '--quiet', '-r', join(E2E_DIR, 'requirements.txt')], { env, label: 'pip install' });
  await run([VENV_PYTHON, '-I', '-m', 'camoucat', 'fetch'], { env, label: 'camoucat fetch' });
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

/** Env of the Python child: no telemetry, and any HTTP call it makes goes to the blocking proxy. */
function pythonEnv(proxyPort: number): Record<string, string> {
  const proxy = `http://127.0.0.1:${proxyPort}`;
  return {
    ...baseEnv(),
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

async function main() {
  const args = parseArgs(Bun.argv.slice(2));
  if (args.command === 'setup') return setup();
  const python = args.command === 'run' ? pythonPath() : null;

  const root = mkdtempSync(join(tmpdir(), 'pm-e2e-'));
  const cleanup: Array<() => unknown> = [];
  // One shutdown for the signal handler and the finally block: the second
  // caller waits for the first instead of exiting halfway through it.
  let shutdownDone: Promise<void> | null = null;
  const shutdown = () =>
    (shutdownDone ??= (async () => {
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
      else rmSync(root, { recursive: true, force: true });
    })());
  const exitCodes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => void shutdown().then(() => process.exit(exitCodes[signal])));
  }

  try {
    const proxy = startBlockingProxy();
    cleanup.push(() => proxy.stop());
    const internalSecret = randomToken();
    const auth = await startAuthStub({ internalSecret });
    cleanup.push(() => auth.stop());

    const started = Date.now();
    // Wait for both even when one fails: a Postgres that is still starting has
    // to reach the cleanup list before the stack is torn down.
    const [pgResult, buildResult] = await Promise.allSettled([
      startPostgres(root, baseEnv()).then(async (pg) => {
        cleanup.push(() => pg.stop());
        await migrate(pg.url);
        return pg;
      }),
      buildClient({ repo: REPO, root, authUrl: auth.url }),
    ]);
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
      apiToken: randomToken(),
      staticDir,
      proxyPort: proxy.port,
    });
    cleanup.push(() => server.stop());
    console.log(`e2e: stack up in ${((Date.now() - started) / 1000).toFixed(1)} s: ${server.url} (demo clock ${DEMO_NOW})`);

    if (args.command === 'serve') {
      console.log(`e2e: serving for ${args.serveSeconds} s; proxy port ${proxy.port}; temp ${root}`);
      await Bun.sleep(args.serveSeconds * 1000);
      return;
    }

    const outDir = join(OUT_DIR, 'react');
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const browser = Bun.spawn(
      [
        python!,
        '-I',
        join(E2E_DIR, 'browser/run.py'),
        '--base', server.url,
        '--proxy', String(proxy.port),
        '--out', outDir,
        '--demo-now', DEMO_NOW,
        ...(args.only ? ['--only', args.only] : []),
      ],
      { env: pythonEnv(proxy.port), stdout: 'inherit', stderr: 'inherit' },
    );
    // On a signal, the children stop before the server they talk to.
    cleanup.push(() => stopChild(browser));
    const browserCode = await browser.exited;

    let compareCode: number | null = null;
    if (browserCode === 0) {
      const compareArgs = args.update ? ['--update'] : [];
      const compare = Bun.spawn(
        [python!, '-I', join(E2E_DIR, 'browser/compare.py'), '--reference', REFERENCE_DIR, '--actual', outDir, ...compareArgs],
        { env: pythonEnv(proxy.port), stdout: 'inherit', stderr: 'inherit' },
      );
      cleanup.push(() => stopChild(compare));
      compareCode = await compare.exited;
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
  } finally {
    await shutdown();
  }
}

await main().catch((error) => {
  console.error(errorText(error));
  process.exit(1);
});
