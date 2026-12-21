// One connection to an agent's terminal: a single-use ticket opens it, then bytes go both ways and the
// size goes as JSON. The host sends the recent output first, then {op:"ready"}.

export interface Size {
  cols: number;
  rows: number;
}

export interface SocketEvents {
  onBytes(bytes: Uint8Array): void;
  onReady(info: { alive: boolean; exitCode: number | null }): void;
  onExit(code: number | null): void;
  /** Closed by the other side or the network, not by close(). */
  onClose(code: number): void;
}

/** Why the host closes a connection. */
export const CLOSE = { AUTH: 4401, GONE: 4404, SLOW: 4408, REPLACED: 4409 } as const;

export interface TerminalSocket {
  send(bytes: Uint8Array<ArrayBuffer>): void;
  /** Kept and sent on open when the connection is not up yet. */
  resize(size: Size): void;
  close(): void;
}

const codeOf = (v: unknown) => (typeof v === 'number' ? v : null);

export function openTerminalSocket(url: string, ticket: string, on: SocketEvents): TerminalSocket {
  const ws = new WebSocket(url);
  let size: Size | null = null;
  let done = false;
  const tell = (frame: Record<string, unknown>) => ws.send(JSON.stringify(frame));
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    tell({ op: 'auth', ticket });
    if (size) tell({ op: 'resize', ...size });
  };
  ws.onmessage = (e: MessageEvent) => {
    if (done) return;
    if (typeof e.data !== 'string') return on.onBytes(new Uint8Array(e.data as ArrayBuffer));
    let m: { op?: unknown; alive?: unknown; exit_code?: unknown; code?: unknown };
    try {
      m = JSON.parse(e.data) as typeof m;
    } catch {
      return;
    }
    if (m.op === 'ready') on.onReady({ alive: m.alive !== false, exitCode: codeOf(m.exit_code) });
    else if (m.op === 'exit') on.onExit(codeOf(m.code));
  };
  ws.onclose = (e: CloseEvent) => {
    if (done) return;
    done = true;
    on.onClose(e.code);
  };
  return {
    send(bytes) {
      if (ws.readyState === WebSocket.OPEN) ws.send(bytes);
    },
    resize(next) {
      size = next;
      if (ws.readyState === WebSocket.OPEN) tell({ op: 'resize', ...next });
    },
    close() {
      done = true;
      ws.close(1000);
    },
  };
}
