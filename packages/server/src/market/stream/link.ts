import {
  AuthorizationError,
  connect as natsConnect,
  createInbox,
  PermissionViolationError,
  type Msg,
  type NatsConnection,
  type NodeConnectionOptions,
  type Subscription,
} from '@nats-io/transport-node';
import { ContractError } from '../errors';
import { inboxPrefix } from './wire';

export type Connect = (options: NodeConnectionOptions) => Promise<NatsConnection>;

export interface LinkOptions {
  /** Provider id, for errors and the log. */
  id: string;
  url: string;
  /** Customer key; never logged and never part of an error. */
  token?: string;
  timeoutMs: number;
  /** How long an unused connection stays open for the next reader. */
  lingerMs: number;
  connect?: Connect;
  log?: (line: string) => void;
}

/** Pause after a failed connect, doubling; readers get the last error at once meanwhile. */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 60_000;
/** A replay of missed trades is best effort: how long to wait for it and how often to ask again. */
const REPLAY_TIMEOUT_MS = 10_000;
const REPLAY_RETRY_MS = 2_500;
const REPLAY_TRIES = 4;

export interface Listener {
  message(data: Uint8Array): void;
  /** The subscription ended: refused by the broker, or its connection is gone. */
  end(error: ContractError): void;
}

/** One connection to the broker. It never reconnects itself: when it ends, every listener is told. */
export class Session {
  private readonly shared = new Map<string, { sub: Subscription; listeners: Set<Listener> }>();
  private replays: Promise<unknown> = Promise.resolve();
  private over: ContractError | null = null;

  constructor(
    private readonly nc: NatsConnection,
    private readonly options: LinkOptions,
    private readonly inbox: string,
  ) {}

  get ended(): boolean {
    return this.over !== null;
  }

  /** The connection is gone (called by the link once). */
  end(error: ContractError): void {
    this.over = error;
    const all = [...this.shared.values()].flatMap((s) => [...s.listeners]);
    this.shared.clear();
    for (const listener of all) listener.end(error);
  }

  /** Listen to a subject. Readers of the same subject share one subscription; returns the way out. */
  listen(subject: string, listener: Listener): () => void {
    if (this.over) {
      listener.end(this.over);
      return () => undefined;
    }
    let shared = this.shared.get(subject);
    if (!shared) {
      const listeners = new Set<Listener>();
      const sub = this.nc.subscribe(subject, {
        callback: (error, msg) => {
          if (error) {
            // The broker ended this subscription; the connection lives on.
            if (this.shared.get(subject)?.listeners === listeners) this.shared.delete(subject);
            const refused = this.refusal(error);
            for (const l of Array.from(listeners)) l.end(refused); // a copy: a listener leaves as it ends
            return;
          }
          for (const l of Array.from(listeners)) l.message(msg.data);
        },
      });
      shared = { sub, listeners };
      this.shared.set(subject, shared);
    }
    const { sub, listeners } = shared;
    listeners.add(listener);
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return;
      if (this.shared.get(subject)?.listeners === listeners) this.shared.delete(subject);
      if (!this.over && !sub.isClosed()) sub.unsubscribe();
    };
  }

  /** Resolves when the broker has seen everything sent so far, the subscriptions included. */
  async settled(): Promise<void> {
    try {
      await this.nc.flush();
    } catch (error) {
      throw this.over ?? this.unavailable('the connection was lost', error);
    }
  }

  async request(subject: string, timeoutMs: number): Promise<Uint8Array> {
    try {
      return (await this.nc.request(subject, undefined, { timeout: timeoutMs })).data;
    } catch (error) {
      if (this.over) throw this.over;
      if (error instanceof PermissionViolationError) throw this.refusal(error);
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw ContractError.of('TIMEOUT', `${this.options.id} did not answer in time`, { provider: this.options.id });
      }
      throw this.unavailable('nobody publishes this market now', error);
    }
  }

  /**
   * Messages of a channel since a moment, as far back as the broker keeps them.
   * Asked one at a time, as the broker limits how often a customer may ask.
   */
  replay(subject: string, sinceUs: number, onMessage: (data: Uint8Array) => void): Promise<void> {
    const run = async () => {
      for (let attempt = 1; !this.over; attempt++) {
        const refused = await this.replayOnce(subject, sinceUs, onMessage);
        if (refused === null) return;
        if (!/retry/.test(refused) || attempt === REPLAY_TRIES) throw this.unavailable(`no replay: ${refused}`);
        await new Promise((resolve) => setTimeout(resolve, REPLAY_RETRY_MS));
      }
      throw this.over;
    };
    const mine = this.replays.then(run);
    this.replays = mine.catch(() => undefined);
    return mine;
  }

  /** Null when the replay is complete, else the broker's reason for refusing it. */
  private replayOnce(subject: string, sinceUs: number, onMessage: (data: Uint8Array) => void): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const reply = createInbox(this.inbox);
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        if (!sub.isClosed()) sub.unsubscribe();
        settle();
      };
      const onReply = (error: Error | null, msg: Msg) => {
        if (error) return finish(() => reject(this.refusal(error)));
        const why = msg.headers?.get('Stream-Replay-Error');
        if (why) return finish(() => resolve(why));
        if (msg.headers?.get('Stream-Replay-End')) return finish(() => resolve(null));
        onMessage(msg.data);
      };
      const timer = setTimeout(() => finish(() => reject(this.unavailable('no answer to a replay request'))), REPLAY_TIMEOUT_MS);
      const sub = this.nc.subscribe(reply, { callback: onReply });
      this.nc.publish(subject, JSON.stringify({ since_us: sinceUs }), { reply });
    });
  }

  private refusal(error: Error): ContractError {
    if (error instanceof PermissionViolationError) {
      return ContractError.of('NOT_SUPPORTED', `the key of ${this.options.id} does not open this market`, { provider: this.options.id });
    }
    return this.over ?? this.unavailable('the subscription ended', error);
  }

  private unavailable(what: string, cause?: unknown): ContractError {
    const error = ContractError.of('UPSTREAM_UNAVAILABLE', `${this.options.id}: ${what}`, { provider: this.options.id });
    if (cause !== undefined) error.cause = cause;
    return error;
  }
}

/**
 * The one connection a provider keeps to the broker, opened when somebody
 * reads and closed a while after the last reader left. The broker ends every
 * connection after an hour (the key is checked again), so a lost connection is
 * routine: readers ask for the next session and go on.
 */
export class StreamLink {
  private session: Session | null = null;
  private opening: Promise<Session> | null = null;
  private readers = 0;
  private linger: ReturnType<typeof setTimeout> | null = null;
  private close: (() => void) | null = null;
  private failures = 0;
  private retryAt = 0;
  private lastError: ContractError | null = null;

  constructor(private readonly options: LinkOptions) {}

  /** Keep the connection for a reader; returns the way to let it go. */
  hold(): () => void {
    this.readers += 1;
    if (this.linger) clearTimeout(this.linger);
    this.linger = null;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.readers -= 1;
      if (this.readers > 0) return;
      this.linger = setTimeout(() => this.close?.(), this.options.lingerMs);
      (this.linger as { unref?: () => void }).unref?.();
    };
  }

  /** The open session, or a new one. After a failed connect the same error comes at once until the pause ends. */
  async open(): Promise<Session> {
    if (this.session) return this.session;
    if (this.opening) return this.opening;
    if (this.lastError && Date.now() < this.retryAt) throw this.lastError;
    this.opening = this.dial();
    try {
      return await this.opening;
    } finally {
      this.opening = null;
    }
  }

  private async dial(): Promise<Session> {
    const { id, url, token, timeoutMs } = this.options;
    const inbox = inboxPrefix(token ?? '');
    let nc: NatsConnection;
    try {
      nc = await (this.options.connect ?? natsConnect)({
        servers: url,
        name: 'profitmaker',
        ...(token ? { token } : {}),
        // With tls:// the key never leaves on a connection that is not encrypted.
        ...(url.startsWith('tls:') ? { tls: {} } : {}),
        inboxPrefix: inbox,
        timeout: timeoutMs,
        reconnect: false,
        ignoreClusterUpdates: true,
        pingInterval: 15_000,
        maxPingOut: 2,
      });
    } catch (error) {
      const refused = error instanceof AuthorizationError;
      const failure = ContractError.of(
        'UPSTREAM_UNAVAILABLE',
        refused ? `${id} refused the server's key: it is wrong, revoked or has no access to market data` : `cannot connect to ${id}`,
        { provider: id },
      );
      failure.cause = error;
      // The same key will be refused again soon, so wait the full pause at once.
      const pause = refused ? RETRY_MAX_MS : Math.min(RETRY_BASE_MS * 2 ** this.failures, RETRY_MAX_MS);
      if (this.lastError?.message !== failure.message) this.log(`${failure.message} (${error instanceof Error ? error.message : String(error)})`);
      this.failures += 1;
      this.retryAt = Date.now() + pause;
      this.lastError = failure;
      throw failure;
    }
    this.failures = 0;
    this.lastError = null;
    this.log(`connected to ${id}`);
    const session = new Session(nc, this.options, inbox);
    this.session = session;
    let idle = false;
    this.close = () => {
      idle = true;
      void nc.close().catch(() => undefined);
    };
    void nc.closed().then((reason) => {
      if (this.session === session) {
        this.session = null;
        this.close = null;
      }
      const why = reason instanceof Error ? reason.message : 'closed by the broker';
      this.log(idle ? `closed the connection to ${id}: nobody reads it` : `lost the connection to ${id}: ${why}`);
      session.end(ContractError.of('UPSTREAM_UNAVAILABLE', `${id}: the connection was lost`, { provider: id }));
    });
    // Everybody may have left while the connection was being made.
    if (this.readers === 0 && this.linger === null) this.close();
    return session;
  }

  private log(line: string): void {
    (this.options.log ?? ((text) => console.log(`[stream] ${text}`)))(line);
  }
}
