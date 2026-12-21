import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';

/**
 * The owner's local install (PROFITMAKER_MODE=local): data lives outside the
 * repo, in PROFITMAKER_HOME (default ~/.profitmaker):
 *   config/config.json   port and install facts
 *   state/env            generated secrets (mode 600), read by run-server.sh
 *   data/                profitmaker.sqlite
 *   logs/                launchd output
 *   app/                 the pinned copy of the build the service runs
 *   agent/work, agent/sessions   for the agent host (mode 700)
 * Secrets are generated once and never printed.
 */

export const DEFAULT_PORT = 8770;
export const SERVER_LABEL = 'com.suenot.profitmaker-server';

export function homeOf(home?: string): string {
  const h = home?.trim() || process.env.PROFITMAKER_HOME?.trim();
  return h ? resolve(h) : join(homedir(), '.profitmaker');
}

/** KEY=value lines of state/env (values stay in memory: callers print keys only). */
export function readEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

const secret = (bytes: number) => randomBytes(bytes).toString('hex');

export interface SetupStep {
  done: boolean;
  what: string;
}

/** Creates the home tree and its secrets; safe to run again (nothing that exists is overwritten). */
export function setup(opts: { home?: string; port?: number; dryRun?: boolean }): SetupStep[] {
  const home = homeOf(opts.home);
  const port = opts.port ?? DEFAULT_PORT;
  const steps: SetupStep[] = [];
  const dir = (path: string, mode: number) => {
    const exists = existsSync(path);
    if (!opts.dryRun) {
      mkdirSync(path, { recursive: true });
      chmodSync(path, mode);
    }
    steps.push({ done: !exists, what: `${exists ? 'keep' : 'create'} ${path} (${mode.toString(8)})` });
  };
  dir(home, 0o700);
  for (const d of ['config', 'data', 'logs', 'app']) dir(join(home, d), 0o700);
  dir(join(home, 'state'), 0o700);
  for (const d of ['agent', 'agent/work', 'agent/sessions']) dir(join(home, d), 0o700);

  const envPath = join(home, 'state', 'env');
  const env = readEnvFile(envPath);
  const wanted: Record<string, () => string> = {
    PROFITMAKER_MODE: () => 'local',
    PORT: () => String(port),
    API_TOKEN: () => secret(24),
    // The page's own token: it alone trades (the API token is the CLI's and an agent's).
    PROFITMAKER_PAGE_TOKEN: () => secret(32),
  };
  const missing = Object.keys(wanted).filter((k) => !env[k]);
  if (missing.length > 0) {
    if (!opts.dryRun) {
      const lines = Object.entries({ ...env, ...Object.fromEntries(missing.map((k) => [k, wanted[k]!()])) }).map(([k, v]) => `${k}=${v}`);
      writeFileSync(envPath, lines.join('\n') + '\n', { mode: 0o600 });
      chmodSync(envPath, 0o600);
    }
    steps.push({ done: true, what: `write ${envPath}: ${missing.join(', ')} (600; values are not printed)` });
  } else {
    if (!opts.dryRun) chmodSync(envPath, 0o600);
    steps.push({ done: false, what: `keep ${envPath} (600)` });
  }

  const configPath = join(home, 'config', 'config.json');
  if (!existsSync(configPath)) {
    if (!opts.dryRun) writeFileSync(configPath, JSON.stringify({ port, created_ts_us: Date.now() * 1000 }, null, 2) + '\n');
    steps.push({ done: true, what: `write ${configPath}` });
  } else steps.push({ done: false, what: `keep ${configPath}` });
  return steps;
}

export interface Check {
  ok: boolean;
  what: string;
  hint?: string;
}

const modeOf = (path: string) => (existsSync(path) ? statSync(path).mode & 0o777 : null);

/** What is set up and running; every failed check says what to do. */
export async function doctor(opts: { home?: string; launchd?: () => Promise<boolean> }): Promise<Check[]> {
  const home = homeOf(opts.home);
  const env = readEnvFile(join(home, 'state', 'env'));
  const port = Number(env.PORT) || DEFAULT_PORT;
  const checks: Check[] = [];
  const bunVersion = process.versions.bun ?? null;
  checks.push({ ok: !!bunVersion && Number(bunVersion.split('.')[0]) >= 1 && Number(bunVersion.split('.')[1]) >= 3, what: `Bun ${bunVersion ?? 'missing'}`, hint: 'install Bun 1.3 or newer: https://bun.sh' });
  checks.push({ ok: modeOf(home) === 0o700, what: `${home} is 700`, hint: 'run: profitmaker setup' });
  checks.push({ ok: modeOf(join(home, 'state', 'env')) === 0o600 && !!env.API_TOKEN, what: 'state/env is 600 and has API_TOKEN', hint: 'run: profitmaker setup' });
  checks.push({ ok: existsSync(join(home, 'app', 'web', 'index.html')), what: 'app/web has the built web client', hint: 'run: bash deploy/local/install.sh' });
  checks.push({ ok: existsSync(join(home, 'app', 'packages', 'server', 'src', 'index.ts')), what: 'app/ has the pinned server', hint: 'run: bash deploy/local/install.sh' });
  let runtime: { mode?: string; version?: string } | null = null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/runtime`, { signal: AbortSignal.timeout(3000) });
    runtime = res.ok ? ((await res.json()) as { mode?: string; version?: string }) : null;
  } catch {
    runtime = null;
  }
  checks.push({ ok: runtime?.mode === 'local', what: runtime ? `server on 127.0.0.1:${port} answers, mode ${runtime.mode}, ${runtime.version}` : `server on 127.0.0.1:${port} answers`, hint: 'run: profitmaker up (or see logs/)' });
  if (process.platform === 'darwin') {
    const loaded = await (opts.launchd ?? (() => launchdLoaded(SERVER_LABEL)))();
    checks.push({ ok: loaded, what: `launchd agent ${SERVER_LABEL} is loaded`, hint: 'run: profitmaker up' });
  }
  return checks;
}

function run(cmd: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(cmd[0]!, cmd.slice(1), (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      done({ code, out: String(stdout) });
    });
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function launchdLoaded(label: string): Promise<boolean> {
  return (await run(['launchctl', 'print', `gui/${process.getuid?.() ?? 501}/${label}`])).code === 0;
}

/** The launchd agent's plist from the template next to this install (deploy/local). */
export function renderPlist(template: string, home: string): string {
  return template.replaceAll('__PMHOME__', home).replaceAll('__HOME__', homedir());
}

const TEMPLATE_DIR = resolve(dirname(new URL(import.meta.url).pathname), '../../../deploy/local');

/** Installs and starts the launchd agent (macOS). */
export async function up(opts: { home?: string }): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('profitmaker up uses launchd, so it runs on macOS only; on Linux run deploy/local/run-server.sh');
  const home = homeOf(opts.home);
  const plist = join(homedir(), 'Library', 'LaunchAgents', `${SERVER_LABEL}.plist`);
  mkdirSync(dirname(plist), { recursive: true });
  writeFileSync(plist, renderPlist(readFileSync(join(TEMPLATE_DIR, `${SERVER_LABEL}.plist`), 'utf8'), home));
  const domain = `gui/${process.getuid?.() ?? 501}`;
  await run(['launchctl', 'bootout', `${domain}/${SERVER_LABEL}`]);
  // bootout is asynchronous: bootstrap again until the old instance is gone.
  for (let i = 0; i < 6; i++) {
    await sleep(1500);
    if ((await run(['launchctl', 'bootstrap', domain, plist])).code === 0) return plist;
  }
  throw new Error(`launchctl bootstrap failed for ${SERVER_LABEL}`);
}

/** Stops and unloads the launchd agent; the home and its data stay. */
export async function down(): Promise<void> {
  if (process.platform !== 'darwin') return;
  await run(['launchctl', 'bootout', `gui/${process.getuid?.() ?? 501}/${SERVER_LABEL}`]);
}

/**
 * The page link of the owner: the local terminal with its page token in the
 * URL fragment, which no server and no log sees. The token goes through a
 * file only the owner can read (600), so it never shows in the process list:
 * the browser opens the file, and the file sends it on. Null without a page
 * token (run setup first).
 */
export function openLink(opts: { home?: string } = {}): { file: string; url: string } | null {
  const home = homeOf(opts.home);
  const env = readEnvFile(join(home, 'state', 'env'));
  const token = env.PROFITMAKER_PAGE_TOKEN;
  // The server's form of a page token (local.ts PAGE_TOKEN_FORM): URL-safe, so it goes into the link as is.
  if (!token || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) return null;
  const port = Number(env.PORT) || DEFAULT_PORT;
  const url = `http://127.0.0.1:${port}/`;
  const file = join(home, 'state', `open-${secret(8)}.html`);
  const target = `${url}#page_token=${token}`;
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Profitmaker</title><script>location.replace(${JSON.stringify(target)})</script>`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return { file, url };
}
