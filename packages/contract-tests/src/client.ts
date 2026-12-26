/** What a client of the server can do: HTTP requests, commands and one stream socket. Every answer is checked against the contract here. */

import { expect } from 'bun:test';
import {
  apiErrorSchema,
  COMMANDS,
  HTTP_STATUS_BY_ERROR,
  serverMessageSchema,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type ErrorBody,
  type ErrorCode,
  type StreamClientMessage,
  type StreamServerMessage,
} from '@profitmaker/types/contract';
import type { Target } from './server';

/** The server under test, opened by setup.ts. */
export function target(): Target {
  const t = (globalThis as { contractTarget?: Target }).contractTarget;
  if (!t) throw new Error('no server under test: run with bun test in packages/contract-tests');
  return t;
}

/** Who sends a request. */
export type Caller = 'alice' | 'bob' | 'admin' | 'api' | 'nobody';

export function tokenOf(caller: Caller, t: Target = target()): string | null {
  if (caller === 'nobody') return null;
  return caller === 'api' ? t.apiToken : t[caller];
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  on?: Target;
}

export async function send(caller: Caller, path: string, opts: RequestOptions = {}): Promise<Response> {
  const t = opts.on ?? target();
  const token = tokenOf(caller, t);
  return fetch(`${t.url}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...opts.headers,
    },
    ...(opts.body === undefined ? {} : { body: typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body) }),
  });
}

/** The whole answer to a request whose path goes out as it is written: `fetch` would clean up `..` first. */
export async function sendRaw(url: string, method: string, path: string, headers: readonly string[], body = ''): Promise<string> {
  const { hostname, port } = new URL(url);
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const decoder = new TextDecoder();
  let answer = '';
  await Bun.connect({
    hostname,
    port: Number(port),
    socket: {
      open: (socket) => void socket.write([`${method} ${path} HTTP/1.1`, `host: ${hostname}:${port}`, 'connection: close', `content-length: ${Buffer.byteLength(body)}`, ...headers, '', body].join('\r\n')),
      data: (_, bytes) => void (answer += decoder.decode(bytes, { stream: true })),
      close: () => resolve(answer),
      error: (_, error) => reject(error),
    },
  });
  return promise;
}

interface Schema<T> {
  parse(value: unknown): T;
}

/** GET an /api/v2 path that must answer 200 with this shape. */
export async function get<T>(schema: Schema<T>, path: string, query: Record<string, string | number> = {}, caller: Caller = 'api', on?: Target): Promise<T> {
  const search = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
  const res = await send(caller, search ? `${path}?${search}` : path, { on });
  const body: unknown = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  return schema.parse(body);
}

/** The answer must be a contract error with this code and the status that belongs to it. */
export async function expectError(res: Response, code: ErrorCode): Promise<ErrorBody> {
  const body: unknown = await res.json();
  const { error } = apiErrorSchema.parse(body);
  expect({ code: error.code, status: res.status }, error.message).toEqual({ code, status: HTTP_STATUS_BY_ERROR[code] });
  return error;
}

export interface CommandOptions {
  headers?: Record<string, string>;
  on?: Target;
}

export const sendCommand = (caller: Caller, name: string, input: unknown = {}, opts: CommandOptions = {}) =>
  send(caller, `/api/v2/commands/${name}`, { method: 'POST', body: input, ...opts });

/** Run a command that must work; its output is checked against the catalog. */
export async function run<N extends CommandName>(caller: Caller, name: N, input: CommandInput<N>, opts: CommandOptions = {}): Promise<CommandOutput<N>> {
  const res = await sendCommand(caller, name, input, opts);
  const body: unknown = await res.json();
  expect(res.status, `${name}: ${JSON.stringify(body)}`).toBe(200);
  return COMMANDS[name].output.parse(body) as CommandOutput<N>;
}

export async function refused(caller: Caller, name: string, input: unknown, code: ErrorCode, opts: CommandOptions = {}): Promise<ErrorBody> {
  return expectError(await sendCommand(caller, name, input, opts), code);
}

type Op = StreamServerMessage['op'];
type MessageOf<O extends Op> = Extract<StreamServerMessage, { op: O }>;

/** One socket of /api/v2/stream. It keeps every message, so a test waits for one that came already or comes later. */
export class StreamClient {
  readonly messages: StreamServerMessage[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private readonly waiting = new Set<() => void>();
  private broken: Error | null = null;
  private nextId = 1;

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const parsed = serverMessageSchema.safeParse(JSON.parse(String(event.data)));
      if (parsed.success) this.messages.push(parsed.data);
      else this.broken ??= new Error(`the server sent a message outside the contract: ${String(event.data).slice(0, 500)}\n${parsed.error.message}`);
      this.wake();
    });
    this.closed = new Promise((done) => {
      socket.addEventListener('close', (event) => {
        done({ code: event.code, reason: event.reason });
        this.broken ??= new Error(`the socket is closed (${event.code} ${event.reason})`);
        this.wake();
      });
    });
  }

  static async open(t: Target = target()): Promise<StreamClient> {
    const socket = new WebSocket(`${t.url.replace(/^http/, 'ws')}/api/v2/stream`);
    const client = new StreamClient(socket);
    await client.next('hello');
    return client;
  }

  /** Open a socket and sign in. */
  static async signedIn(caller: Exclude<Caller, 'nobody'>, t: Target = target()): Promise<StreamClient> {
    const client = await StreamClient.open(t);
    client.send({ op: 'auth', token: tokenOf(caller, t)! });
    await client.next('authenticated');
    return client;
  }

  private wake() {
    for (const check of this.waiting) check();
  }

  send(message: StreamClientMessage | string): void {
    this.socket.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  id(): string {
    return `t${this.nextId++}`;
  }

  /** The first message of this kind that matches, at or after position `from`. */
  next<O extends Op>(op: O, match: (message: MessageOf<O>) => boolean = () => true, opts: { from?: number; timeoutMs?: number } = {}): Promise<MessageOf<O>> {
    let position = opts.from ?? 0;
    return new Promise((resolve, reject) => {
      const finish = (act: () => void) => {
        clearTimeout(timer);
        this.waiting.delete(check);
        act();
      };
      const check = () => {
        for (; position < this.messages.length; position++) {
          const message = this.messages[position]!;
          if (message.op === op && match(message as MessageOf<O>)) return finish(() => resolve(message as MessageOf<O>));
        }
        if (this.broken) finish(() => reject(this.broken!));
      };
      const timer = setTimeout(
        () => finish(() => reject(new Error(`no ${op} message in time; last: ${JSON.stringify(this.messages.slice(-3)).slice(0, 800)}`))),
        opts.timeoutMs ?? 10_000,
      );
      this.waiting.add(check);
      check();
    });
  }

  /** Run a command over the socket. */
  async command(name: string, input: Record<string, unknown> = {}): Promise<MessageOf<'command:result'>> {
    const id = this.id();
    this.send({ op: 'command', id, name, input });
    return this.next('command:result', (m) => m.id === id);
  }

  async close(): Promise<void> {
    this.socket.close();
    await this.closed;
  }
}
