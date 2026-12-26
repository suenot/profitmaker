import { createSignal } from 'solid-js';
import type { CommandInput, CommandName, CommandOutput, StreamClientMessage, StreamServerMessage } from '@profitmaker/types/contract';
import { randomId } from '../lib/ids';
import { ApiError, canSendToken } from './http';
import { orUnknownOutcome } from './unknownOutcome';

/**
 * One WebSocket to `/api/v2/stream` for the page: market topics, commands,
 * the user's state events and the commands an agent sends to the page.
 *
 * - After `hello` the client signs in with the token, if it has one;
 *   `authenticated` names the user. Public market data needs no sign-in.
 * - A dropped socket comes back after 1, 2 and 4 s, then every 15 s, and at
 *   once when somebody else sees the server answer again (`retryNow`).
 *   `failures` counts the drop and the failed attempts in a row (0 once a
 *   socket says hello); above 3 the quick retries are spent, and the data
 *   client polls REST meanwhile.
 * - Solid commits signal writes on a microtask, so the client decides on
 *   plain copies; the signals only make the same values reactive.
 * - A rejected token (close 4401) is not tried again: the client waits until
 *   the token changes.
 * - A renewed token of the same user goes over the open socket (contract
 *   1.18.0), so the data keeps flowing and no command in flight is lost. Any
 *   other change (another identity, a sign-out) opens a new socket.
 */

export type StreamState = 'idle' | 'connecting' | 'open' | 'closed';
type ServerOp = StreamServerMessage['op'];
type MessageOf<O extends ServerOp> = Extract<StreamServerMessage, { op: O }>;

export interface StreamOptions {
  /** ws(s) URL of /api/v2/stream. */
  url: () => string;
  token: () => string | undefined;
  WebSocketImpl?: typeof WebSocket;
  retryMs?: readonly number[];
  slowRetryMs?: number;
  pingMs?: number;
  commandTimeoutMs?: number;
  /** How often the token is looked at for a change (a local read, no request). */
  tokenCheckMs?: number;
  /** Whether two tokens are one user's: a renewed token then keeps the socket. */
  sameUser?: (a: string, b: string) => boolean;
}

/** A renewed token the server did not take is sent again after this long. */
const OFFER_AGAIN_MS = 60_000;

export const AUTH_REJECTED = 4401;

/** The stream URL of a server base URL: http -> ws, https -> wss. */
export function streamUrlOf(base: string): string {
  const url = new URL(base.replace(/\/+$/, '') + '/api/v2/stream');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export type Stream = ReturnType<typeof createStream>;

export function createStream(opts: StreamOptions) {
  const WS = opts.WebSocketImpl ?? WebSocket;
  const retry = opts.retryMs ?? [1000, 2000, 4000];
  const slow = opts.slowRetryMs ?? 15_000;
  const pingMs = opts.pingMs ?? 30_000;
  const commandTimeoutMs = opts.commandTimeoutMs ?? 15_000;
  const tokenCheckMs = opts.tokenCheckMs ?? 5000;

  const [stateSig, setStateSig] = createSignal<StreamState>('idle');
  const [userIdSig, setUserIdSig] = createSignal<string | null>(null);
  const [connectionIdSig, setConnectionIdSig] = createSignal<string | null>(null);
  const [failuresSig, setFailuresSig] = createSignal(0);
  const cur = { state: 'idle' as StreamState, userId: null as string | null, connectionId: null as string | null, failures: 0 };
  const setState = (v: StreamState) => {
    cur.state = v;
    setStateSig(v);
  };
  const setUserId = (v: string | null) => {
    cur.userId = v;
    setUserIdSig(v);
  };
  const setConnectionId = (v: string | null) => {
    cur.connectionId = v;
    setConnectionIdSig(v);
  };
  const setFailures = (v: number) => {
    cur.failures = v;
    setFailuresSig(v);
  };
  // Reactive reads that answer the current value, not the last committed one.
  const state = () => (stateSig(), cur.state);
  const userId = () => (userIdSig(), cur.userId);
  const connectionId = () => (connectionIdSig(), cur.connectionId);
  const failures = () => (failuresSig(), cur.failures);

  const listeners = new Map<ServerOp, Set<(m: StreamServerMessage) => void>>();
  const pending = new Map<string, { name: CommandName; resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }>();
  let ws: WebSocket | null = null;
  let running = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let tokenTimer: ReturnType<typeof setInterval> | null = null;
  /** Token this socket signed in with (or undefined for a public socket). */
  let usedToken: string | undefined;
  /** A token the server refused: not tried again. */
  let rejectedToken: string | undefined;
  /** A renewed token sent over the open socket; the old one counts until the server says "authenticated". */
  let offered: { token: string; at: number } | null = null;
  const renewedListeners = new Set<() => void>();
  let attempts = 0;
  let contract: string | null = null;

  const emit = (m: StreamServerMessage) => {
    for (const fn of listeners.get(m.op) ?? []) {
      try {
        fn(m);
      } catch (err) {
        console.error(`[stream] a ${m.op} handler failed`, err);
      }
    }
  };

  const failPending = (why: string) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(orUnknownOutcome(p.name, new ApiError('NETWORK', why, 0, true)));
      pending.delete(id);
    }
  };

  const clearTimers = () => {
    if (retryTimer) clearTimeout(retryTimer);
    if (pingTimer) clearInterval(pingTimer);
    retryTimer = null;
    pingTimer = null;
  };

  const currentToken = (): string | undefined => {
    const t = opts.token();
    if (!t) return undefined;
    try {
      return canSendToken(opts.url().replace(/^ws/, 'http')) ? t : undefined;
    } catch {
      return undefined;
    }
  };

  function scheduleRetry() {
    if (!running) return;
    const delay = attempts < retry.length ? retry[attempts]! : slow;
    attempts++;
    setFailures(attempts);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      open();
    }, delay);
  }

  function open() {
    if (!running) return;
    clearTimers();
    offered = null;
    usedToken = currentToken();
    if (usedToken && usedToken === rejectedToken) {
      setState('closed');
      return; // wait for another token (checked by the token timer)
    }
    let socket: WebSocket;
    try {
      socket = new WS(opts.url());
    } catch (err) {
      console.warn('[stream] cannot open the stream', err);
      setState('closed');
      scheduleRetry();
      return;
    }
    ws = socket;
    setState('connecting');
    socket.onmessage = (e: MessageEvent) => {
      if (ws !== socket) return;
      let m: StreamServerMessage;
      try {
        m = JSON.parse(String(e.data)) as StreamServerMessage;
      } catch {
        return;
      }
      if (m.op === 'hello') {
        attempts = 0;
        setFailures(0);
        setConnectionId(m.connection_id);
        contract = m.contract_version;
        setState('open');
        if (usedToken) socket.send(JSON.stringify({ op: 'auth', token: usedToken } satisfies StreamClientMessage));
        pingTimer = setInterval(() => send({ op: 'ping' }), pingMs);
      } else if (m.op === 'authenticated') {
        if (offered && cur.userId !== null) {
          // Still the same sign-in: nothing to load again.
          usedToken = offered.token;
          offered = null;
          for (const fn of renewedListeners) fn();
          return;
        }
        setUserId(m.user_id);
      } else if (m.op === 'error' && offered && m.id === undefined && m.topic === undefined && m.error.code === 'CONFLICT') {
        // A server from before contract 1.18.0, or one that sees another user behind the token.
        reconnect();
        return;
      } else if (m.op === 'command:result') {
        const p = pending.get(m.id);
        if (p) {
          pending.delete(m.id);
          clearTimeout(p.timer);
          if (m.ok) p.resolve(m.result);
          else p.reject(new ApiError(m.error?.code ?? 'INTERNAL', m.error?.message ?? 'the command failed', 0, m.error?.retryable === true, m.error?.outcome === 'unknown'));
        }
      }
      emit(m);
    };
    socket.onclose = (e: CloseEvent) => {
      if (ws !== socket) return;
      ws = null;
      clearTimers();
      setState('closed');
      setUserId(null);
      setConnectionId(null);
      failPending('the stream closed');
      if (e.code === AUTH_REJECTED) {
        rejectedToken = usedToken;
        console.warn('[stream] the server refused the token; waiting for another one');
        return;
      }
      scheduleRetry();
    };
    socket.onerror = () => {
      // onclose follows and schedules the retry
    };
  }

  function close() {
    const socket = ws;
    ws = null;
    clearTimers();
    failPending('the stream closed');
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      try {
        socket.close(1000, 'bye');
      } catch {
        // already closed
      }
    }
    setState('closed');
    setUserId(null);
    setConnectionId(null);
  }

  /** Hands a renewed token to the server over the open socket. */
  function offer(token: string) {
    if (offered?.token === token && Date.now() - offered.at < OFFER_AGAIN_MS) return;
    if (send({ op: 'auth', token })) offered = { token, at: Date.now() };
  }

  /** The server answers again: the next attempt is due now. Does nothing unless the stream waits for one. */
  function retryNow() {
    if (retryTimer) open();
  }

  function reconnect() {
    if (!running) return;
    close();
    attempts = 0;
    open();
  }

  /** The server or its token changed (connection screen): forget the rejected token and connect again. */
  function retarget() {
    rejectedToken = undefined;
    contract = null;
    reconnect();
  }

  /** Another token than the socket signed in with: the same user's is handed over, anyone else's needs a new socket. */
  function checkToken() {
    if (!running) return;
    const now = currentToken();
    if (now === usedToken) return;
    if (now !== rejectedToken) rejectedToken = undefined;
    if (now && usedToken && cur.userId !== null && opts.sameUser?.(usedToken, now)) offer(now);
    else reconnect();
  }

  function send(m: StreamClientMessage): boolean {
    if (!ws || cur.state !== 'open' || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(m));
    return true;
  }

  return {
    state,
    userId,
    connectionId,
    failures,
    /** The contract the server spoke when it last said hello; null before that (not reactive). */
    contractVersion: (): string | null => contract,
    /** Signed in: commands and user events flow. */
    ready: () => state() === 'open' && userId() !== null,
    start() {
      if (running) return;
      running = true;
      attempts = 0;
      open();
      tokenTimer = setInterval(checkToken, tokenCheckMs);
    },
    stop() {
      running = false;
      if (tokenTimer) clearInterval(tokenTimer);
      tokenTimer = null;
      close();
      setState('idle');
    },
    /** A new socket now (another identity, another server). */
    reconnect,
    retryNow,
    retarget,
    /** Looks at the token now, not at the next regular check (the user has just signed in or out on the page). */
    checkToken,
    /** Calls back each time the open socket took a renewed token of its user; returns the unsubscribe. */
    onRenewed(fn: () => void): () => void {
      renewedListeners.add(fn);
      return () => renewedListeners.delete(fn);
    },
    /** The token the current socket signed in with (not reactive). */
    authToken: (): string | undefined => usedToken,
    send,
    on<O extends ServerOp>(op: O, fn: (m: MessageOf<O>) => void): () => void {
      let set = listeners.get(op);
      if (!set) listeners.set(op, (set = new Set()));
      const f = fn as (m: StreamServerMessage) => void;
      set.add(f);
      return () => set!.delete(f);
    },
    /** Runs a catalog command over the signed-in socket. */
    command<N extends CommandName>(name: N, input: CommandInput<N>): Promise<CommandOutput<N>> {
      return new Promise((resolve, reject) => {
        const id = randomId('c-');
        if (cur.userId === null) {
          reject(new ApiError('NETWORK', 'the stream is not signed in', 0, true));
          return;
        }
        if (!send({ op: 'command', id, name, input: input as Record<string, unknown> })) {
          reject(new ApiError('NETWORK', 'the stream is not open', 0, true));
          return;
        }
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(orUnknownOutcome(name, new ApiError('TIMEOUT', `${name} got no answer in time`, 0, true)));
        }, commandTimeoutMs);
        pending.set(id, { name, resolve: resolve as (v: unknown) => void, reject, timer });
      });
    },
  };
}
