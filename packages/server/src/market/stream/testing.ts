import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { channelSubject, replaySubject, snapshotSubject, type Channel, type WireKind } from './wire';

/** Test doubles for the Stream provider. Not imported by production code. */

interface Client {
  socket: Socket;
  subs: Map<string, string>;
}

type Levels = Array<[string, string]>;

/**
 * A NATS broker and Stream's edge behind it, small enough for a spec: plain
 * TCP, core subjects without wildcards, one book per channel, replay of the
 * trades it published.
 */
export class FakeStream {
  /** Null accepts every key. */
  token: string | null = null;
  /** Subjects the key does not open. */
  readonly denied = new Set<string>();
  /** The edge answers requests for the book. */
  answering = true;
  /** Published trades are lost on the way (the edge still counts and keeps them). */
  losing = false;
  connections = 0;
  epoch = 'run-1';
  private readonly server: Server;
  private readonly clients = new Set<Client>();
  private readonly seq = new Map<string, number>();
  private readonly books = new Map<string, { channel: Channel; bids: Levels; asks: Levels; atUs: number }>();
  private readonly history = new Map<string, string[]>();

  private constructor() {
    this.server = createServer((socket) => this.serve(socket));
  }

  static async start(): Promise<FakeStream> {
    const fake = new FakeStream();
    await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
    return fake;
  }

  get url(): string {
    return `nats://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  get subscriptions(): string[] {
    return [...this.clients].flatMap((c) => [...c.subs.values()]).filter((s) => !s.startsWith('_INBOX.')).sort();
  }

  /** Cut every connection, as the broker does when a session ends. */
  drop(): void {
    for (const { socket } of this.clients) socket.destroy();
  }

  async stop(): Promise<void> {
    this.drop();
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** A new run of the edge: numbering starts again. */
  restart(epoch: string): void {
    this.epoch = epoch;
    this.seq.clear();
  }

  setBook(channel: Channel, bids: Levels, asks: Levels, atUs: number): void {
    this.books.set(snapshotSubject(channel), { channel, bids, asks, atUs });
  }

  trade(channel: Channel, id: string, price: string, qty: string, atUs: number, side = 'buy'): void {
    const text = this.publish(channel, 'trade', { trade_id: id, price, qty, side }, atUs);
    const key = replaySubject(channel);
    this.history.set(key, [...(this.history.get(key) ?? []), text]);
  }

  delta(channel: Channel, bids: Levels, asks: Levels, atUs: number): void {
    const book = this.books.get(snapshotSubject(channel));
    if (book) {
      const merge = (levels: Levels, changes: Levels) => [...levels.filter(([p]) => !changes.some(([q]) => q === p)), ...changes.filter(([, qty]) => qty !== '0')];
      Object.assign(book, { bids: merge(book.bids, bids), asks: merge(book.asks, asks), atUs });
    }
    this.publish(channel, 'book', { update: 'delta', bids, asks }, atUs);
  }

  status(channel: Channel, state: string, atUs: number): void {
    this.publish(channel, 'status', { state }, atUs);
  }

  private publish(channel: Channel, kind: WireKind, data: unknown, atUs: number): string {
    const subject = channelSubject(channel, kind);
    const seq = (this.seq.get(subject) ?? 0) + 1;
    this.seq.set(subject, seq);
    const text = this.envelope(channel, kind, seq, data, atUs);
    if (!this.losing) this.send(subject, text);
    return text;
  }

  private envelope(channel: Channel, kind: WireKind, seq: number, data: unknown, atUs: number): string {
    return JSON.stringify({ v: 1, ...channel, epoch: this.epoch, seq: String(seq), observed_at_us: String(atUs + 250), exchange_ts_us: String(atUs), kind, data });
  }

  private send(subject: string, payload: string, headers?: string): void {
    const body = Buffer.from(payload);
    for (const { socket, subs } of this.clients) {
      for (const [sid, wanted] of subs) {
        const matches = wanted === subject || (wanted.endsWith('.*') && subject.startsWith(wanted.slice(0, -1)));
        if (!matches) continue;
        if (headers === undefined) socket.write(`MSG ${subject} ${sid} ${body.length}\r\n`);
        else socket.write(`HMSG ${subject} ${sid} ${Buffer.byteLength(headers)} ${Buffer.byteLength(headers) + body.length}\r\n${headers}`);
        socket.write(body);
        socket.write('\r\n');
      }
    }
  }

  private serve(socket: Socket): void {
    const client: Client = { socket, subs: new Map() };
    let buffer = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('close', () => this.clients.delete(client));
    socket.write(`INFO ${JSON.stringify({ server_id: 'fake', version: '2.15.3', proto: 1, headers: true, max_payload: 1_048_576, auth_required: this.token !== null })}\r\n`);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        const [op = '', ...args] = buffer.subarray(0, end).toString().split(/\s+/);
        const size = /^H?PUB$/i.test(op) ? Number(args.at(-1)) : null;
        if (size !== null && buffer.length < end + 2 + size + 2) return;
        const line = buffer.subarray(0, end).toString();
        const headerSize = /^HPUB$/i.test(op) ? Number(args.at(-2)) : 0;
        const payload = size === null ? '' : buffer.subarray(end + 2 + headerSize, end + 2 + size).toString();
        buffer = buffer.subarray(end + 2 + (size === null ? 0 : size + 2));
        this.handle(client, op.toUpperCase(), args, line, payload);
      }
    });
  }

  private handle(client: Client, op: string, args: string[], line: string, payload: string): void {
    const { socket, subs } = client;
    if (op === 'CONNECT') {
      const { auth_token } = JSON.parse(line.slice('CONNECT '.length)) as { auth_token?: string };
      if (this.token !== null && auth_token !== this.token) {
        socket.end("-ERR 'Authorization Violation'\r\n");
        return;
      }
      this.connections += 1;
      this.clients.add(client);
    } else if (op === 'PING') socket.write('PONG\r\n');
    else if (op === 'SUB') {
      const [subject, sid] = [args[0]!, args.at(-1)!];
      if (this.denied.has(subject)) socket.write(`-ERR 'Permissions Violation for Subscription to "${subject}"'\r\n`);
      else subs.set(sid, subject);
    } else if (op === 'UNSUB') subs.delete(args[0]!);
    else if (op === 'PUB' || op === 'HPUB') this.answer(args[0]!, args[1]!, payload);
  }

  private answer(subject: string, reply: string, payload: string): void {
    if (subject.startsWith('mdsnap.')) {
      const book = this.books.get(subject);
      if (!book || !this.answering) return;
      const seq = this.seq.get(channelSubject(book.channel, 'book')) ?? 1;
      this.seq.set(channelSubject(book.channel, 'book'), seq);
      this.send(reply, this.envelope(book.channel, 'book', seq, { update: 'snapshot', bids: book.bids, asks: book.asks }, book.atUs));
    } else if (subject.startsWith('mdreplay.')) {
      const { since_us } = JSON.parse(payload) as { since_us: number };
      const kept = (this.history.get(subject) ?? []).filter((text) => Number(JSON.parse(text).observed_at_us) >= since_us);
      for (const text of kept) this.send(reply, text);
      this.send(reply, '', `NATS/1.0\r\nStream-Replay-End: ${kept.length}\r\n\r\n`);
    }
  }
}
