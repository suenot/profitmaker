import { CONTRACT_VERSION, ordersTopicOf, topicOf } from '@profitmaker/types/contract';
import type { Dashboard, ErrorCode, Group, StateChangedEvent, StreamClientMessage, StreamServerMessage, Widget } from '@profitmaker/types/contract';

/**
 * An in-memory Profitmaker server behind a fake WebSocket, for tests of the
 * stream client and the command bus. It speaks the /api/v2/stream protocol:
 * hello, auth (see tokens), market topics, commands on dashboards, widgets,
 * groups and settings, state:changed with rev and origin, ui:command.
 */

type Row = Record<string, unknown>;
const T = 1_766_000_000_000_000;

export class FakeServer {
  sockets = new Set<FakeSocket>();
  dashboards: Dashboard[] = [];
  widgets: Widget[] = [];
  groups: Group[] = [];
  settings: Record<string, unknown> = {};
  rev = 0;
  seq = 0;
  /** The exchange accounts accounts.list returns. */
  accounts: Array<Record<string, unknown>> = [];
  /** Key sources that did not give their accounts. */
  accountsUnavailable: Array<Record<string, unknown>> = [];
  /** Every command the server ran: [origin, name]. */
  log: Array<[string, string]> = [];
  uiResults: Array<{ command_id: string; ok: boolean; error?: string; data?: unknown }> = [];
  refuse = false;
  /** Who a token belongs to; any other token is refused. */
  tokens: Record<string, string> = { good: 'u1' };
  /** Every token a socket signed in with, in order. */
  auths: string[] = [];
  /** A server from before contract 1.18.0: a signed-in socket takes no second token. */
  oneSignIn = false;
  /** The contract version it says hello with. */
  contract: string = CONTRACT_VERSION;
  /** Commands get no answer (a socket that hangs). */
  mute = false;
  /** Commands whose answers wait for release() (the server has run them: an answer still on its way). */
  hold = new Set<string>();
  held: Array<() => void> = [];
  release() {
    for (const deliver of this.held.splice(0)) deliver();
  }
  /** New sockets fail to open (the server is down). */
  down = false;
  /** Answers to subscribe wait for release(). */
  holdSubscribed = false;
  /** Providers that refuse what is asked of them by name: id -> error code. */
  refusals: Record<string, ErrorCode> = {};
  /** Why it does not stream own orders; null: it does. */
  ordersRefusal: ErrorCode | null = 'NOT_SUPPORTED';
  subscribes: string[] = [];
  unsubscribes: string[] = [];
  resyncs: string[] = [];

  /** Sends a market message to every socket subscribed to its topic. */
  push(m: StreamServerMessage & { topic: string }) {
    for (const s of this.sockets) if (s.topics.has(m.topic)) s.deliver(m);
  }

  /** The WebSocket class the client under test gets: every socket talks to this server. */
  WebSocket: typeof WebSocket = socketClassFor(this);

  nextId(prefix: string) {
    return `${prefix}${++this.seq}`;
  }

  emit(e: Omit<StateChangedEvent, 'rev'>) {
    const event = { ...e, rev: ++this.rev } as StateChangedEvent;
    for (const s of this.sockets) if (s.userId) s.deliver({ op: 'state:changed', event });
  }

  /** Runs a command as some origin; returns its output. */
  run(origin: string, name: string, input: Row): unknown {
    this.log.push([origin, name]);
    // A refusal hits writes; reads still answer, as on the real server.
    if (this.refuse && !name.endsWith('.list') && name !== 'dashboards.get') throw Object.assign(new Error('refused'), { code: 'FORBIDDEN' });
    const dash = (id: unknown) => this.dashboards.find((d) => d.id === id);
    switch (name) {
      case 'dashboards.list':
        return { dashboards: this.dashboards };
      case 'dashboards.get': {
        const d = dash(input.dashboard_id);
        if (!d) throw Object.assign(new Error('no dashboard'), { code: 'NOT_FOUND' });
        return { ...d, widgets: this.widgets.filter((w) => w.dashboard_id === d.id) };
      }
      case 'dashboards.create': {
        const d: Dashboard = { id: this.nextId('d'), title: String(input.title), description: null, is_default: input.is_default === true, layout: {}, created_ts_us: T as never, updated_ts_us: T as never };
        this.dashboards.push(d);
        this.emit({ domain: 'dashboard', action: 'created', id: d.id, data: d, origin });
        return d;
      }
      case 'dashboards.update': {
        const d = dash(input.dashboard_id)!;
        if (typeof input.title === 'string') d.title = input.title;
        this.emit({ domain: 'dashboard', action: 'updated', id: d.id, data: d, origin });
        return d;
      }
      case 'dashboards.delete': {
        this.dashboards = this.dashboards.filter((d) => d.id !== input.dashboard_id);
        this.emit({ domain: 'dashboard', action: 'deleted', id: String(input.dashboard_id), data: {}, origin });
        return { deleted: input.dashboard_id };
      }
      case 'widgets.add': {
        const w: Widget = {
          id: this.nextId('w'), dashboard_id: String(input.dashboard_id), type: String(input.type), default_title: String(input.default_title ?? input.type),
          user_title: (input.user_title as string) ?? null, position: input.position as Widget['position'], pre_collapse_position: null,
          config: (input.config as Row) ?? {}, group_id: (input.group_id as string) ?? null, show_group_selector: input.show_group_selector !== false,
          is_visible: input.is_visible !== false, is_minimized: false, created_ts_us: T as never, updated_ts_us: T as never,
        };
        this.widgets.push(w);
        this.emit({ domain: 'widget', action: 'created', id: w.id, data: w, origin });
        return w;
      }
      case 'widgets.update': {
        const w = this.widgets.find((x) => x.id === input.widget_id);
        if (!w) throw Object.assign(new Error('no widget'), { code: 'NOT_FOUND' });
        for (const [k, v] of Object.entries(input)) if (k !== 'widget_id') (w as unknown as Row)[k] = v;
        this.emit({ domain: 'widget', action: 'updated', id: w.id, data: w, origin });
        return w;
      }
      case 'widgets.setFrames': {
        const out: Widget[] = [];
        for (const f of input.frames as Array<{ widget_id: string; position: Widget['position'] }>) {
          const w = this.widgets.find((x) => x.id === f.widget_id);
          if (!w) continue;
          w.position = f.position;
          out.push(w);
          this.emit({ domain: 'widget', action: 'updated', id: w.id, data: w, origin });
        }
        return { widgets: out };
      }
      case 'widgets.move': {
        const w = this.widgets.find((x) => x.id === input.widget_id)!;
        w.position = { ...w.position, x: Number(input.x), y: Number(input.y) };
        this.emit({ domain: 'widget', action: 'updated', id: w.id, data: w, origin });
        return w;
      }
      case 'widgets.remove': {
        const w = this.widgets.find((x) => x.id === input.widget_id);
        this.widgets = this.widgets.filter((x) => x.id !== input.widget_id);
        this.emit({ domain: 'widget', action: 'deleted', id: String(input.widget_id), data: w ?? {}, origin });
        return { deleted: input.widget_id };
      }
      case 'groups.list':
        return { groups: this.groups };
      case 'groups.create': {
        const g: Group = { id: this.nextId('g'), name: String(input.name), color: String(input.color ?? 'transparent'), trading_pair: (input.trading_pair as string) ?? null, account: null, exchange: (input.exchange as string) ?? null, market: (input.market as string) ?? null, description: null, created_ts_us: T as never, updated_ts_us: T as never };
        this.groups.push(g);
        this.emit({ domain: 'group', action: 'created', id: g.id, data: g, origin });
        return g;
      }
      case 'groups.update': {
        const g = this.groups.find((x) => x.id === input.group_id)!;
        for (const [k, v] of Object.entries(input)) if (k !== 'group_id') (g as unknown as Row)[k] = v;
        this.emit({ domain: 'group', action: 'updated', id: g.id, data: g, origin });
        return g;
      }
      case 'groups.delete':
        this.groups = this.groups.filter((g) => g.id !== input.group_id);
        this.emit({ domain: 'group', action: 'deleted', id: String(input.group_id), data: {}, origin });
        return { deleted: input.group_id };
      case 'settings.list':
        return { settings: this.settings };
      case 'accounts.list':
        return { accounts: this.accounts, ...(this.accountsUnavailable.length > 0 ? { unavailable: this.accountsUnavailable } : {}) };
      case 'settings.set':
        this.settings[String(input.key)] = input.value;
        this.emit({ domain: 'settings', action: 'updated', id: String(input.key), data: { key: input.key, value: input.value }, origin });
        return { key: input.key, value: input.value };
      case 'settings.delete':
        delete this.settings[String(input.key)];
        this.emit({ domain: 'settings', action: 'deleted', id: String(input.key), data: { key: input.key, value: null }, origin });
        return { deleted: input.key };
      default:
        throw Object.assign(new Error(`unknown ${name}`), { code: 'NOT_FOUND' });
    }
  }

  /** A page-targeted command, as MCP sends it; resolves with the page's answer. */
  async uiCommand(type: string, payload: unknown) {
    const command_id = this.nextId('ui');
    for (const s of this.sockets) if (s.userId) s.deliver({ op: 'ui:command', command_id, type, payload });
    for (let i = 0; i < 50; i++) {
      const r = this.uiResults.find((x) => x.command_id === command_id);
      if (r) return r;
      await new Promise((res) => setTimeout(res, 2));
    }
    throw new Error('no ui:result');
  }

  dropAll(code = 1006) {
    // serverClose leaves the set: iterate over a copy.
    for (const s of Array.from(this.sockets)) s.serverClose(code);
  }
}

export class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  userId: string | null = null;
  connectionId: string;
  topics = new Set<string>();
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  url: string;
  private server: FakeServer;
  constructor(url: string, server: FakeServer) {
    this.url = url;
    this.server = server;
    this.connectionId = server.nextId('conn-');
    server.sockets.add(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.deliver({ op: 'hello', server_version: 'test', contract_version: this.server.contract, connection_id: this.connectionId });
    });
  }
  deliver(m: StreamServerMessage) {
    if (this.readyState !== 1) return;
    const data = JSON.stringify(m);
    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
  }
  send(raw: string) {
    const m = JSON.parse(raw) as StreamClientMessage;
    if (m.op === 'auth') {
      const user = this.server.tokens[m.token];
      if (this.userId && (this.server.oneSignIn || (user && user !== this.userId))) {
        this.deliver({ op: 'error', error: { code: 'CONFLICT', message: 'already signed in', retryable: false }, fatal: false });
      } else if (user) {
        this.userId = user;
        this.server.auths.push(m.token);
        this.deliver({ op: 'authenticated', user_id: user });
      } else if (this.userId) {
        this.deliver({ op: 'error', error: { code: 'UNAUTHORIZED', message: 'invalid token', retryable: false }, fatal: false });
      } else {
        this.deliver({ op: 'error', error: { code: 'UNAUTHORIZED', message: 'invalid token', retryable: false }, fatal: true });
        queueMicrotask(() => this.serverClose(4401));
      }
    } else if (m.op === 'command') {
      if (this.server.mute) return;
      if (!this.userId) {
        this.deliver({ op: 'command:result', id: m.id, ok: false, error: { code: 'UNAUTHORIZED', message: 'sign in first', retryable: false } });
        return;
      }
      let answer: StreamServerMessage;
      try {
        const result = this.server.run(this.connectionId, m.name, (m.input ?? {}) as Row);
        answer = { op: 'command:result', id: m.id, ok: true, result } as StreamServerMessage;
      } catch (err) {
        const code = (err as { code?: string }).code ?? 'INTERNAL';
        answer = { op: 'command:result', id: m.id, ok: false, error: { code: code as never, message: (err as Error).message, retryable: false } };
      }
      // A held answer is the state when the command ran, as on the wire.
      if (this.server.hold.has(m.name)) {
        const frozen = structuredClone(answer);
        this.server.held.push(() => this.deliver(frozen));
      }
      else this.deliver(answer);
    } else if (m.op === 'ui:result') {
      this.server.uiResults.push({ command_id: m.command_id, ok: m.ok, ...(m.error ? { error: m.error } : {}), ...(m.data === undefined ? {} : { data: m.data }) });
    } else if (m.op === 'subscribe') {
      const c = m.channel;
      const topic = c.type === 'orders' ? ordersTopicOf(c) : topicOf(c);
      this.server.subscribes.push(topic);
      // As the hub does: one subscription to a topic a socket, and a refusal names the request.
      const provider = c.type === 'orders' ? undefined : c.provider;
      const refusal = c.type === 'orders' ? this.server.ordersRefusal : provider && this.server.refusals[provider];
      const code = this.topics.has(topic) ? 'CONFLICT' : refusal;
      if (code) {
        this.deliver({ op: 'error', id: m.id, topic, error: { code, message: code, retryable: false }, fatal: true });
        return;
      }
      this.topics.add(topic);
      const answer = () => this.deliver({ op: 'subscribed', id: m.id, topic, provider: provider ?? 'demo', transport: 'push', interval_ms: null });
      if (this.server.holdSubscribed) this.server.held.push(answer);
      else answer();
    } else if (m.op === 'unsubscribe') {
      this.topics.delete(m.topic);
      this.server.unsubscribes.push(m.topic);
      this.deliver({ op: 'unsubscribed', topic: m.topic });
    } else if (m.op === 'resync') {
      this.server.resyncs.push(m.topic);
    } else if (m.op === 'ping') {
      this.deliver({ op: 'pong' });
    }
  }
  close() {
    this.serverClose(1000);
  }
  serverClose(code: number) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.server.sockets.delete(this);
    queueMicrotask(() => this.onclose?.({ code } as CloseEvent));
  }
}

function socketClassFor(server: FakeServer): typeof WebSocket {
  return class extends FakeSocket {
    constructor(url: string) {
      if (server.down) throw new Error('connection refused');
      super(url, server);
    }
  } as unknown as typeof WebSocket;
}
