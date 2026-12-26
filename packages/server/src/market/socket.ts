import type { Server, ServerWebSocket, WebSocketHandler } from 'bun';
import {
  clientMessageSchema,
  CONTRACT_VERSION,
  errorBody,
  ordersTopicOf,
  type ErrorBody,
  type StreamServerMessage,
} from '@profitmaker/types/contract';
import type { HubClient, StreamHub } from './hub';

export interface StreamSocketData {
  id: string;
  userId: string | null;
  billingUserId: string | null;
  /** The newest token the socket signed in with; kept in memory for its commands, never sent. */
  token?: string;
  client?: HubClient;
}

/** What a command run over the socket answered. */
export type StreamCommandResult = { ok: true; result: unknown } | { ok: false; error: ErrorBody };

export interface StreamIdentity {
  userId: string;
  billingUserId: string | null;
}

export interface StreamSocketOptions {
  hub: StreamHub;
  serverVersion: string;
  /** Browser origins allowed to open the socket; requests without Origin (servers, CLI) pass. */
  allowedOrigins: readonly string[];
  /** Resolve a token as the HTTP gate does: API token, session, SSO. */
  authenticate: (token: string) => Promise<StreamIdentity | null>;
  /** A terminal page of this user answered a ui:command. */
  onUiResult: (userId: string, result: { id: string; ok: boolean; error?: string; data?: unknown }) => void;
  /** Run a catalog command as the signed-in caller (index.ts: POST /api/v2/commands/:name in-process). */
  runCommand: (token: string, connectionId: string, name: string, input: unknown) => Promise<StreamCommandResult>;
}

/** Topic of a user's own events (state:changed, ui:command). Provider ids cannot start with '@'. */
export const userTopic = (userId: string): string => `@user:${userId}`;

export const STREAM_PATH = '/api/v2/stream';
const MAX_MESSAGE_BYTES = 64 * 1024;

/**
 * WebSocket `/api/v2/stream` on the API port, on Bun's own WebSocket server
 * and pub/sub. The server wraps Elysia in Bun.serve for the static fallback,
 * so the socket is upgraded there rather than through Elysia's `.ws`; the
 * transport is the same. A browser cannot set headers on a WebSocket, so the
 * client signs in with an `auth` message; public market data needs none.
 */
export function createStreamSocket(options: StreamSocketOptions) {
  const send = (ws: ServerWebSocket<StreamSocketData>, message: StreamServerMessage) => {
    ws.send(JSON.stringify(message));
  };

  const clientOf = (ws: ServerWebSocket<StreamSocketData>): HubClient => {
    if (!ws.data.client) {
      ws.data.client = {
        id: ws.data.id,
        get billingUserId() {
          return ws.data.billingUserId;
        },
        send: (message) => send(ws, message),
        join: (topic) => ws.subscribe(topic),
        leave: (topic) => ws.unsubscribe(topic),
      };
    }
    return ws.data.client;
  };

  const websocket: WebSocketHandler<StreamSocketData> = {
    maxPayloadLength: MAX_MESSAGE_BYTES,
    idleTimeout: 120,
    open(ws) {
      send(ws, { op: 'hello', server_version: options.serverVersion, contract_version: CONTRACT_VERSION, connection_id: ws.data.id });
    },
    async message(ws, raw) {
      let json: unknown;
      try {
        json = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
      } catch {
        send(ws, { op: 'error', error: errorBody('BAD_REQUEST', 'messages are JSON objects'), fatal: false });
        return;
      }
      const parsed = clientMessageSchema.safeParse(json);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue ? `${issue.path.join('.') || 'message'}: ${issue.message}` : 'invalid message';
        send(ws, { op: 'error', error: errorBody('BAD_REQUEST', where), fatal: false });
        return;
      }
      const msg = parsed.data;
      switch (msg.op) {
        case 'auth': {
          let identity: StreamIdentity | null = null;
          try {
            identity = await options.authenticate(msg.token);
          } catch (error) {
            console.error('[stream] authenticate failed:', error);
          }
          // Read after the wait: two sign-ins sent at once must not make one socket hear two users.
          const signedIn = ws.data.userId;
          if (!identity) {
            // A page renewing its token keeps the sign-in it has.
            send(ws, { op: 'error', error: errorBody('UNAUTHORIZED', 'invalid token'), fatal: signedIn === null });
            if (signedIn === null) ws.close(4401, 'invalid token');
            return;
          }
          if (signedIn !== null && signedIn !== identity.userId) {
            send(ws, { op: 'error', error: errorBody('CONFLICT', 'signed in as another user: open a new connection'), fatal: false });
            return;
          }
          ws.data.userId = identity.userId;
          ws.data.billingUserId = identity.billingUserId;
          ws.data.token = msg.token;
          if (signedIn === null) ws.subscribe(userTopic(identity.userId));
          send(ws, { op: 'authenticated', user_id: identity.userId });
          return;
        }
        case 'subscribe':
          if (msg.channel.type === 'orders') {
            const error = errorBody('NOT_SUPPORTED', 'this server does not stream orders: ask GET /api/v2/account/orders');
            send(ws, { op: 'error', id: msg.id, topic: ordersTopicOf(msg.channel), error, fatal: true });
            return;
          }
          options.hub.subscribe(clientOf(ws), msg.id, msg.channel);
          return;
        case 'unsubscribe':
          options.hub.unsubscribe(clientOf(ws), msg.topic);
          return;
        case 'resync':
          options.hub.resync(clientOf(ws), msg.topic);
          return;
        case 'ping':
          send(ws, { op: 'pong', ...(msg.id ? { id: msg.id } : {}) });
          return;
        case 'command': {
          if (!ws.data.token) {
            send(ws, { op: 'command:result', id: msg.id, ok: false, error: errorBody('UNAUTHORIZED', 'sign in with an auth message first') });
            return;
          }
          const answer = await options.runCommand(ws.data.token, ws.data.id, msg.name, msg.input ?? {});
          send(ws, answer.ok ? { op: 'command:result', id: msg.id, ok: true, result: answer.result } : { op: 'command:result', id: msg.id, ok: false, error: answer.error });
          return;
        }
        case 'ui:result':
          if (!ws.data.userId) return;
          options.onUiResult(ws.data.userId, { id: msg.command_id, ok: msg.ok, error: msg.error, data: msg.data });
          return;
      }
    },
    close(ws) {
      options.hub.drop(clientOf(ws));
    },
  };

  return {
    websocket,
    /** Answer a request for STREAM_PATH: undefined after a successful upgrade. */
    upgrade(req: Request, server: Server<StreamSocketData>): Response | undefined {
      const origin = req.headers.get('origin');
      if (origin && !options.allowedOrigins.includes(origin)) return new Response('Origin not allowed', { status: 403 });
      const data: StreamSocketData = { id: crypto.randomUUID(), userId: null, billingUserId: null };
      if (server.upgrade(req, { data })) return undefined;
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    },
  };
}
