import { describe, expect, it } from 'vitest';
import type { ServerWebSocket } from 'bun';
import { createStreamSocket, userTopic, type StreamSocketData } from './socket';
import type { StreamHub } from './hub';
import { CONTRACT_VERSION } from '@profitmaker/types/contract';

function fakeWs() {
  const ws = {
    data: { id: 'w1', userId: null, billingUserId: null } as StreamSocketData,
    sent: [] as any[],
    topics: new Set<string>(),
    closedWith: null as null | number,
    send(text: string) {
      this.sent.push(JSON.parse(text));
    },
    subscribe(t: string) {
      this.topics.add(t);
    },
    unsubscribe(t: string) {
      this.topics.delete(t);
    },
    close(code: number) {
      this.closedWith = code;
    },
  };
  return ws;
}

type Identity = { userId: string; billingUserId: string | null };
function setup(identity: Identity | null = { userId: 'u1', billingUserId: 'b1' }, more: Record<string, Identity> = {}) {
  const calls: string[] = [];
  const results: unknown[] = [];
  const hub = {
    subscribe: (c: { id: string; billingUserId?: string | null }, id: string) => calls.push(`sub:${c.id}:${id}:${c.billingUserId}`),
    unsubscribe: (_c: unknown, topic: string) => calls.push(`unsub:${topic}`),
    resync: (_c: unknown, topic: string) => calls.push(`resync:${topic}`),
    drop: (c: { id: string }) => calls.push(`drop:${c.id}`),
  } as unknown as StreamHub;
  const socket = createStreamSocket({
    hub,
    serverVersion: '9.9.9',
    allowedOrigins: ['https://terminal.example'],
    authenticate: async (token) => (token === 'good' ? identity : (more[token] ?? null)),
    onUiResult: (userId, r) => results.push({ userId, ...r }),
    runCommand: async (token, connectionId, name, input) =>
      name === 'widgets.move'
        ? { ok: true, result: { token, connectionId, input } }
        : { ok: false, error: { code: 'NOT_FOUND', message: `unknown command '${name}'`, retryable: false } },
  });
  return { socket, calls, results };
}

const msg = async (socket: ReturnType<typeof createStreamSocket>, ws: ReturnType<typeof fakeWs>, m: unknown) =>
  socket.websocket.message!(ws as unknown as ServerWebSocket<StreamSocketData>, typeof m === 'string' ? m : JSON.stringify(m));

describe('/api/v2/stream socket', () => {
  it('says hello, answers ping, refuses junk without closing', async () => {
    const { socket } = setup();
    const ws = fakeWs();
    socket.websocket.open!(ws as unknown as ServerWebSocket<StreamSocketData>);
    await msg(socket, ws, 'not json');
    await msg(socket, ws, { op: 'launch' });
    await msg(socket, ws, { op: 'ping', id: 'p' });
    expect(ws.sent.map((m) => m.op)).toEqual(['hello', 'error', 'error', 'pong']);
    expect(ws.sent[0]).toMatchObject({ server_version: '9.9.9', contract_version: CONTRACT_VERSION, connection_id: 'w1' });
    expect(ws.sent[1]).toMatchObject({ fatal: false, error: { code: 'BAD_REQUEST' } });
    expect(ws.closedWith).toBeNull();
  });

  it('auth joins the user topic and carries the billing identity to the hub', async () => {
    const { socket, calls } = setup();
    const ws = fakeWs();
    await msg(socket, ws, { op: 'auth', token: 'good' });
    await msg(socket, ws, { op: 'subscribe', id: 's1', channel: { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'trades' } });
    expect(ws.topics.has(userTopic('u1'))).toBe(true);
    expect(ws.sent.map((m) => m.op)).toEqual(['authenticated']);
    expect(calls).toEqual(['sub:w1:s1:b1']);
  });

  it('says that it does not stream the orders of an account', async () => {
    const { socket, calls } = setup();
    const ws = fakeWs();
    await msg(socket, ws, { op: 'auth', token: 'good' });
    await msg(socket, ws, { op: 'subscribe', id: 'o1', channel: { type: 'orders', account_id: 'env:main', exchange: 'binance', market: 'spot' } });
    expect(ws.sent.at(-1)).toMatchObject({ op: 'error', id: 'o1', topic: 'account:env:main:binance:spot::orders', fatal: true, error: { code: 'NOT_SUPPORTED' } });
    expect(calls).toEqual([]);
  });

  it('takes a newer token of the same user on a signed-in socket', async () => {
    const { socket } = setup({ userId: 'u1', billingUserId: 'b1' }, { newer: { userId: 'u1', billingUserId: 'b1' }, other: { userId: 'u2', billingUserId: 'b2' } });
    const ws = fakeWs();
    await msg(socket, ws, { op: 'auth', token: 'good' });
    await msg(socket, ws, { op: 'auth', token: 'newer' });
    expect(ws.sent.map((m) => m.op)).toEqual(['authenticated', 'authenticated']);
    await msg(socket, ws, { op: 'command', id: 'c1', name: 'widgets.move', input: {} });
    expect(ws.sent.at(-1)).toMatchObject({ ok: true, result: { token: 'newer' } });

    // A token that is not valid, or another user's, leaves the sign-in as it was.
    await msg(socket, ws, { op: 'auth', token: 'bad' });
    expect(ws.sent.at(-1)).toMatchObject({ op: 'error', fatal: false, error: { code: 'UNAUTHORIZED' } });
    await msg(socket, ws, { op: 'auth', token: 'other' });
    expect(ws.sent.at(-1)).toMatchObject({ op: 'error', fatal: false, error: { code: 'CONFLICT' } });
    await msg(socket, ws, { op: 'command', id: 'c2', name: 'widgets.move', input: {} });
    expect(ws.sent.at(-1)).toMatchObject({ ok: true, result: { token: 'newer' } });
    expect([...ws.topics]).toEqual([userTopic('u1')]);
    expect(ws.closedWith).toBeNull();
  });

  it('two users signing in at once on one socket: the second is refused', async () => {
    const { socket } = setup({ userId: 'u1', billingUserId: null }, { other: { userId: 'u2', billingUserId: null } });
    const ws = fakeWs();
    await Promise.all([msg(socket, ws, { op: 'auth', token: 'good' }), msg(socket, ws, { op: 'auth', token: 'other' })]);
    expect(ws.sent.map((m) => m.op)).toEqual(['authenticated', 'error']);
    expect([...ws.topics]).toEqual([userTopic('u1')]);
  });

  it('a bad token closes the socket', async () => {
    const { socket } = setup();
    const ws = fakeWs();
    await msg(socket, ws, { op: 'auth', token: 'bad' });
    expect(ws.sent[0]).toMatchObject({ op: 'error', fatal: true, error: { code: 'UNAUTHORIZED' } });
    expect(ws.closedWith).toBe(4401);
  });

  it('ui:result counts only from a signed-in page; close drops the client', async () => {
    const { socket, results, calls } = setup();
    const ws = fakeWs();
    await msg(socket, ws, { op: 'ui:result', command_id: 'c1', ok: true });
    await msg(socket, ws, { op: 'auth', token: 'good' });
    await msg(socket, ws, { op: 'ui:result', command_id: 'c2', ok: false, error: 'no' });
    socket.websocket.close!(ws as unknown as ServerWebSocket<StreamSocketData>, 1000, '');
    expect(results).toEqual([{ userId: 'u1', id: 'c2', ok: false, error: 'no', data: undefined }]);
    expect(calls).toEqual(['drop:w1']);
  });

  it('runs commands for a signed-in socket only, with its connection id as origin', async () => {
    const { socket } = setup();
    const ws = fakeWs();
    await msg(socket, ws, { op: 'command', id: 'c0', name: 'widgets.move', input: {} });
    await msg(socket, ws, { op: 'auth', token: 'good' });
    await msg(socket, ws, { op: 'command', id: 'c1', name: 'widgets.move', input: { widget_id: 'w', x: 1, y: 2 } });
    await msg(socket, ws, { op: 'command', id: 'c2', name: 'nope' });
    const results = ws.sent.filter((m) => m.op === 'command:result');
    expect(results[0]).toMatchObject({ id: 'c0', ok: false, error: { code: 'UNAUTHORIZED' } });
    expect(results[1]).toEqual({ op: 'command:result', id: 'c1', ok: true, result: { token: 'good', connectionId: 'w1', input: { widget_id: 'w', x: 1, y: 2 } } });
    expect(results[2]).toMatchObject({ id: 'c2', ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('refuses a foreign browser origin before the upgrade', () => {
    const { socket } = setup();
    let upgraded = 0;
    const server = { upgrade: () => (upgraded++, true) } as never;
    const evil = socket.upgrade(new Request('http://x/api/v2/stream', { headers: { origin: 'https://evil.example' } }), server);
    expect(evil?.status).toBe(403);
    expect(socket.upgrade(new Request('http://x/api/v2/stream', { headers: { origin: 'https://terminal.example' } }), server)).toBeUndefined();
    expect(socket.upgrade(new Request('http://x/api/v2/stream'), server)).toBeUndefined();
    expect(upgraded).toBe(2);
  });
});
