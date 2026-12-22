import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * KeyBook on this computer (keybook.marketmaker.cc), through the program it
 * ships: `keybook mcp` answers one JSON-RPC message a line on its stdin and
 * stdout. Listing entries shows no secret; a secret comes only after KeyBook
 * has asked the person at the computer.
 */

export interface KeybookEntry {
  id: string;
  name: string;
  folder: string;
  username: string;
  hasPassword: boolean;
  hasNotes: boolean;
}

export interface Keybook {
  /** Entries whose name, site, user name or folder holds the text. */
  find(text: string): Promise<KeybookEntry[]>;
  secret(id: string, field: 'password' | 'notes', reason: string): Promise<string>;
}

/** KeyBook said no: the request was not confirmed, or the vault stayed locked. */
export class KeybookRefused extends Error {}

type Env = Record<string, string | undefined>;

/** A person has this long to find the sensor or type the vault password. */
const ASK_MS = 120_000;
/** The program is stopped after this long without a request. */
const IDLE_MS = 15 * 60_000;
/**
 * KeyBook refuses a question that comes within 2 s of the one before it, with the
 * same answer as a "no" of its owner. A touch can take less, so the next one waits.
 */
const GAP_MS = 2_100;
/** Nobody types a password faster: a list that came sooner came without a question. */
const TYPED_MS = 500;
const PASSED_ON = /^(HOME|PATH|TMPDIR|USER|LOGNAME|LANG|LC_.*|DISPLAY|WAYLAND_DISPLAY|XDG_.*|DBUS_SESSION_BUS_ADDRESS|KEYBOOK_(?!FOLDER$|BIN$).*)$/;

/** Where the keybook program is; null when it is not installed. */
export function findKeybook(env: Env = process.env): string | null {
  const runs = (path: string) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  const named = env.KEYBOOK_BIN?.trim();
  if (named) return isAbsolute(named) && runs(named) ? named : null;
  const inApp = 'KeyBook.app/Contents/MacOS/keybook';
  const places = [
    ...(env.PATH ?? '').split(delimiter).filter(isAbsolute).map((dir) => join(dir, 'keybook')),
    join('/Applications', inApp),
    join(homedir(), 'Applications', inApp),
  ];
  return places.find(runs) ?? null;
}

interface Session {
  call(method: string, params: unknown, ms: number): Promise<unknown>;
  stop(): void;
  readonly ended: boolean;
}

function open(bin: string, env: Env): Session {
  // The server's own settings hold its secrets: the program gets only what it needs to run.
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => PASSED_ON.test(name)));
  const child = spawn(bin, ['mcp'], { env: own, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let ended = false;
  let sent = 0;
  let rest = '';
  const end = () => {
    ended = true;
    rest = '';
    for (const w of waiting.values()) w.reject(new Error('KeyBook stopped'));
    waiting.clear();
  };
  child.on('error', end);
  // Not 'exit': its last answer may still be on the way then.
  child.on('close', end);
  child.stdin.on('error', end);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      let message: { id?: unknown; result?: unknown };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const w = typeof message?.id === 'number' ? waiting.get(message.id) : undefined;
      if (!w) continue;
      waiting.delete(message.id as number);
      // An error object is not read: its text may repeat what was asked.
      if (message.result === undefined) w.reject(new Error('KeyBook did not understand the request'));
      else w.resolve(message.result);
    }
  });
  const stop = () => {
    end();
    child.kill();
  };
  return {
    get ended() {
      return ended;
    },
    stop,
    call(method, params, ms) {
      if (ended) return Promise.reject(new Error('KeyBook stopped'));
      const id = (sent += 1);
      return new Promise((resolve, reject) => {
        const late = setTimeout(() => {
          waiting.delete(id);
          reject(new KeybookRefused('no answer in time'));
          // The question may still be on the screen: it goes away with the program.
          stop();
        }, ms);
        const done = <T>(then: (value: T) => void) => (value: T) => {
          clearTimeout(late);
          then(value);
        };
        waiting.set(id, { resolve: done(resolve), reject: done(reject) });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
  };
}

export function openKeybook(bin: string, opts: { env?: Env; askMs?: number; idleMs?: number; gapMs?: number } = {}): Keybook & { close(): void } {
  const { env = process.env, askMs = ASK_MS, idleMs = IDLE_MS, gapMs = GAP_MS } = opts;
  let session: Session | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<unknown> = Promise.resolve();
  /** When KeyBook takes the next question. */
  let nextAt = 0;
  const close = () => {
    clearTimeout(idle);
    session?.stop();
    session = null;
  };

  const tool = async (name: string, args: unknown): Promise<string> => {
    clearTimeout(idle);
    if (!session || session.ended) {
      session = open(bin, env);
      try {
        // KeyBook shows this name in its question and writes it to its journal.
        await session.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'profitmaker', version: '1' } }, 15_000);
      } catch {
        close();
        throw new Error('KeyBook did not start');
      }
    }
    const question = name === 'get_secret';
    const early = question ? nextAt - Date.now() : 0;
    if (early > 0) await new Promise((resolve) => setTimeout(resolve, early));
    const asked = Date.now();
    const answer = (await session.call('tools/call', { name, arguments: args }, askMs)) as { content?: { type: string; text?: string }[]; isError?: boolean };
    if (question || Date.now() - asked >= TYPED_MS) nextAt = Date.now() + gapMs;
    idle = setTimeout(close, idleMs);
    idle.unref?.();
    if (answer.isError) throw new KeybookRefused('not confirmed');
    const text = answer.content?.find((c) => c.type === 'text')?.text;
    if (typeof text !== 'string') throw new Error('KeyBook gave no answer');
    return text;
  };
  // One question at a time: the clock of the next one starts when it is asked.
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work, work);
    last = mine.catch(() => {});
    return mine;
  };

  return {
    close,
    find: (text) =>
      inTurn(async () => {
        const found: unknown = JSON.parse(await tool('find_entries', { query: text, kind: 'login' }));
        if (!Array.isArray(found)) throw new Error('KeyBook gave no list');
        return found.map((e: Record<string, unknown>) => ({
          id: String(e.id ?? ''),
          name: String(e.name ?? ''),
          folder: String(e.folder ?? ''),
          username: String(e.username ?? ''),
          hasPassword: e.has_password === true,
          hasNotes: e.has_notes === true,
        }));
      }),
    secret: (id, field, reason) => inTurn(() => tool('get_secret', { id, field, reason })),
  };
}
