import type { Server as SocketIOServer, Socket } from 'socket.io';
import { userRoom } from './stateEvents';

export interface UiCommandResult {
  id: string;
  ok: boolean;
  /** Present when ok=false. */
  error?: string;
  /** Optional payload returned by the client (e.g. get_ui_state). */
  data?: unknown;
}

interface PendingCommand {
  resolve: (result: UiCommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

let io: SocketIOServer | null = null;

/** The user's v2 stream sockets: how many there are and how to reach them (set from index.ts). */
export interface UiCommandsV2Bridge {
  count(userId: string): number;
  send(userId: string, command: { id: string; type: string; payload: unknown }): void;
}
let v2: UiCommandsV2Bridge | null = null;

export function setUiCommandsV2(bridge: UiCommandsV2Bridge): void {
  v2 = bridge;
}

/** In-flight commands awaiting a client ack, keyed by command id. */
const pending = new Map<string, PendingCommand>();

export function setUiCommandsIO(server: SocketIOServer): void {
  io = server;
}

/** Settle a pending command with the first page's answer (Socket.IO or v2 stream). */
export function resolveUiCommand(result: UiCommandResult): void {
  if (!result || typeof result.id !== 'string') return;
  const entry = pending.get(result.id);
  if (!entry) return; // already resolved or timed out
  clearTimeout(entry.timer);
  pending.delete(result.id);
  entry.resolve({
    id: result.id,
    ok: !!result.ok,
    error: result.error,
    data: result.data,
  });
}

/** Register the ui:command:result ack handler on a freshly connected socket. */
export function registerUiCommandSocket(socket: Socket): void {
  socket.on('ui:command:result', (result: UiCommandResult) => resolveUiCommand(result));
}

/** Number of pages a user has open: Socket.IO room members plus v2 stream sockets. */
async function roomSize(userId: string): Promise<number> {
  const v2Count = v2?.count(userId) ?? 0;
  if (!io) return v2Count;
  const sockets = await io.in(userRoom(userId)).fetchSockets();
  return sockets.length + v2Count;
}

/** Tells every open page of the user something, without waiting for an answer (e.g. close a dialog). */
export function broadcastUiCommand(userId: string, type: string, payload: unknown): void {
  const command = { id: crypto.randomUUID(), type, payload };
  io?.to(userRoom(userId)).emit('ui:command', command);
  v2?.send(userId, command);
}

/**
 * Emit a ui:command to a user's room and await the first client's
 * ui:command:result ack. Resolves with { ok:false, error } when no client is
 * connected or the timeout elapses — the caller maps that to an HTTP error.
 */
export async function dispatchUiCommand(params: {
  userId: string;
  type: string;
  payload: unknown;
  timeoutMs?: number;
}): Promise<UiCommandResult> {
  const id = crypto.randomUUID();
  const timeoutMs = params.timeoutMs ?? 5000;

  if (!io && !v2) {
    return { id, ok: false, error: 'Socket.IO not initialized' };
  }

  const clients = await roomSize(params.userId);
  if (clients === 0) {
    return { id, ok: false, error: 'No UI client connected' };
  }

  return new Promise<UiCommandResult>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ id, ok: false, error: `ui:command timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    pending.set(id, { resolve, timer });

    const command = { id, type: params.type, payload: params.payload };
    io?.to(userRoom(params.userId)).emit('ui:command', command);
    v2?.send(params.userId, command);
  });
}
