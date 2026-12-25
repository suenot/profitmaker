export interface UiCommandResult {
  id: string;
  ok: boolean;
  /** Present when ok=false. */
  error?: string;
  /** Optional payload returned by the client (e.g. get_ui_state). */
  data?: unknown;
}

interface PendingCommand {
  userId: string;
  resolve: (result: UiCommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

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

/** Settle a pending command with the first answer (ui:result on the stream) from a page of the user it was sent to. */
export function resolveUiCommand(userId: string, result: UiCommandResult): void {
  if (!result || typeof result.id !== 'string') return;
  const entry = pending.get(result.id);
  if (!entry || entry.userId !== userId) return; // already resolved, timed out, or somebody else's
  clearTimeout(entry.timer);
  pending.delete(result.id);
  entry.resolve({
    id: result.id,
    ok: !!result.ok,
    error: result.error,
    data: result.data,
  });
}

/** Tells every open page of the user something, without waiting for an answer (e.g. close a dialog). */
export function broadcastUiCommand(userId: string, type: string, payload: unknown): void {
  v2?.send(userId, { id: crypto.randomUUID(), type, payload });
}

/**
 * Send a ui:command to every open page of the user and await the first page's
 * answer. Resolves with { ok:false, error } when no client is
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

  const bridge = v2;
  if (!bridge || bridge.count(params.userId) === 0) {
    return { id, ok: false, error: 'No UI client connected' };
  }

  return new Promise<UiCommandResult>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ id, ok: false, error: `ui:command timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    pending.set(id, { userId: params.userId, resolve, timer });

    bridge.send(params.userId, { id, type: params.type, payload: params.payload });
  });
}