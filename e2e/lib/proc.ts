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
  /** The run's stop signal: once it is aborted the command does not start, and a running one is stopped. */
  signal?: AbortSignal;
}

/** Run a command to the end; throw with the tail of its output when it fails. */
export async function run(cmd: string[], opts: RunOptions): Promise<string> {
  opts.signal?.throwIfAborted();
  const child = stopOnAbort(Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdout: 'pipe', stderr: 'pipe' }), opts.signal);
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
  opts.signal?.throwIfAborted();
  const fd = openSync(opts.log, 'w');
  try {
    return stopOnAbort(Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdout: fd, stderr: fd }), opts.signal);
  } finally {
    closeSync(fd);
  }
}

interface Child {
  kill(signal?: number | NodeJS.Signals): void;
  exited: Promise<number>;
}

/** Stop a child: SIGTERM, then SIGKILL if it is still running after a grace period. */
export async function stopChild(child: Child, graceMs = 5000) {
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
  try {
    await child.exited;
  } finally {
    clearTimeout(timer);
  }
}

/** Stop `child` the way stopChild() does once `signal` is aborted. Returns the child. */
export function stopOnAbort<T extends Child>(child: T, signal?: AbortSignal): T {
  if (!signal) return child;
  const onAbort = () => void stopChild(child);
  if (signal.aborted) onAbort();
  else {
    signal.addEventListener('abort', onAbort, { once: true });
    void child.exited.then(() => signal.removeEventListener('abort', onAbort));
  }
  return child;
}

/** PIDs of the processes whose command line names `path`. */
async function pidsNaming(path: string): Promise<number[]> {
  const ps = Bun.spawn(['ps', '-Ao', 'pid=,args='], { stdout: 'pipe', stderr: 'ignore' });
  const text = await new Response(ps.stdout).text();
  const code = await ps.exited;
  // A failed ps prints nothing, which would read as "nothing runs there".
  if (code !== 0) throw new Error(`ps exited with ${code}`);
  return text.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match?.[2]?.includes(path) ? [Number(match[1])] : [];
  });
}

/**
 * Return once no process names `path` in its command line. A browser that
 * keeps its profile under `path` outlives the Python child that started it
 * when that child is killed: give it time to close, then SIGTERM it, then
 * SIGKILL it. Throws if one still runs.
 */
export async function reapNaming(path: string, graceMs = 5000): Promise<void> {
  for (const signal of [null, 'SIGTERM', 'SIGKILL'] as const) {
    let pids = await pidsNaming(path);
    if (signal) {
      for (const pid of pids) {
        try {
          process.kill(pid, signal);
        } catch {
          // it exited meanwhile
        }
      }
    }
    const end = Date.now() + graceMs;
    while (pids.length && Date.now() < end) {
      await Bun.sleep(200);
      pids = await pidsNaming(path);
    }
    if (!pids.length) return;
  }
  throw new Error(`processes still run in ${path}: ${(await pidsNaming(path)).join(', ')}`);
}
