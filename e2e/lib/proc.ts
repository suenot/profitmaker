/**
 * Child processes of a run. Every child gets an explicit environment built
 * from `baseEnv()`, never the caller's own, so a secret exported in the shell
 * or written to a .env file cannot reach the server, the build or the browser.
 */

import { closeSync, openSync } from 'node:fs';

/** The bun binary that runs this script, so children use the same Bun. */
export const BUN = process.execPath;

/** The variables every child needs to find its tools, and nothing else. */
export function baseEnv(): Record<string, string> {
  const env: Record<string, string> = { LANG: 'en_US.UTF-8', TZ: 'UTC', NO_COLOR: '1' };
  for (const key of ['PATH', 'HOME', 'TMPDIR']) {
    const value = Bun.env[key];
    if (value) env[key] = value;
  }
  return env;
}

export interface RunOptions {
  cwd?: string;
  env: Record<string, string>;
  /** Names the step in the error message. */
  label: string;
}

/** Run a command to the end; throw with the tail of its output when it fails. */
export async function run(cmd: string[], opts: RunOptions): Promise<string> {
  const child = Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`${opts.label} failed (exit ${code}):\n${(out + err).slice(-4000)}`);
  }
  return out;
}

/** A long-running child whose stdout and stderr go to one log file. */
export function spawnLogged(cmd: string[], opts: RunOptions & { log: string }) {
  const fd = openSync(opts.log, 'w');
  try {
    return Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdout: fd, stderr: fd });
  } finally {
    closeSync(fd);
  }
}

/** Stop a child: SIGTERM, then SIGKILL if it is still running after a grace period. */
export async function stopChild(child: { kill(signal?: number | NodeJS.Signals): void; exited: Promise<number> }, graceMs = 5000) {
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
  try {
    await child.exited;
  } finally {
    clearTimeout(timer);
  }
}
