import { createSignal } from 'solid-js';
import { HostError, type AgentHost, type AgentStatus, type PresetId } from './host';
import { CLOSE, openTerminalSocket, type TerminalSocket } from './socket';
import type { AgentTerminal } from './terminal';

/** What the column shows over, or under, the terminal. */
export type View =
  | { kind: 'connecting' }
  | { kind: 'live' }
  /** The agent's program ended; its last output stays on the screen. */
  | { kind: 'ended'; code: number | null }
  /** Another page or window took this terminal over. */
  | { kind: 'replaced' }
  /** The host does not answer; the page keeps trying. */
  | { kind: 'offline' }
  /** No agent CLI on this computer. */
  | { kind: 'none' }
  /** The installed agents are switched off in the settings. */
  | { kind: 'off' }
  | { kind: 'error'; message: string };

const FIRST_RETRY_MS = 1000;
const LAST_RETRY_MS = 30_000;

export interface AgentSessionDeps {
  host: AgentHost;
  /** The agent to start with. */
  preset: PresetId;
  open?: typeof openTerminalSocket;
  /** Runs `fn` later; returns what cancels it. */
  later?: (fn: () => void, ms: number) => () => void;
}

export type AgentSession = ReturnType<typeof createAgentSession>;

/**
 * The connection of one column to one agent session: asks the host for a live
 * session of the chosen agent (a new one resumes the last conversation), opens
 * its terminal, and opens it again when the network or the host drops it. The
 * session belongs to the host: closing the column leaves it running.
 */
export function createAgentSession(deps: AgentSessionDeps) {
  const open = deps.open ?? openTerminalSocket;
  const later =
    deps.later ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });
  const [view, setView] = createSignal<View>({ kind: 'connecting' });
  const [status, setStatus] = createSignal<AgentStatus | null>(null);
  const [preset, setPreset] = createSignal<PresetId>(deps.preset);
  /** The agent runs, but its access to the terminal is gone: only a new session gets it back. */
  const [lost, setLost] = createSignal(false);

  // Plain variables: signals commit on a microtask, and the next step needs the value now.
  let wanted = deps.preset;
  let attempt = 0;
  let ended = false;
  let sessionId: string | null = null;
  let socket: TerminalSocket | null = null;
  let cancelRetry: (() => void) | null = null;
  let delay = FIRST_RETRY_MS;
  let terminal: AgentTerminal | null = null;
  let gotTerminal: (t: AgentTerminal) => void = () => undefined;
  const terminalReady = new Promise<AgentTerminal>((resolve) => (gotTerminal = resolve));

  function drop() {
    cancelRetry?.();
    cancelRetry = null;
    socket?.close();
    socket = null;
  }

  function retry() {
    cancelRetry?.();
    cancelRetry = later(() => void connect(), delay);
    delay = Math.min(delay * 2, LAST_RETRY_MS);
  }

  function failed(err: unknown) {
    if (err instanceof HostError && err.code === 'OFFLINE') {
      setView({ kind: 'offline' });
      retry();
    } else {
      setView({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** `restart` ends the running session first. Every call replaces the one before it. */
  async function connect(restart = false): Promise<void> {
    const mine = ++attempt;
    const stale = () => mine !== attempt;
    drop();
    ended = false;
    sessionId = null;
    setLost(false);
    setView((v) => (v.kind === 'offline' && !restart ? v : { kind: 'connecting' }));
    try {
      const s = await deps.host.status();
      if (stale()) return;
      setStatus(s);
      const usable = s.presets.filter((p) => p.available && p.enabled);
      const chosen = usable.find((p) => p.id === wanted) ?? usable[0];
      if (!chosen) {
        setView({ kind: s.presets.some((p) => p.available) ? 'off' : 'none' });
        return;
      }
      setPreset(chosen.id);
      setView({ kind: 'connecting' });
      const running = s.sessions.find((x) => x.preset === chosen.id && x.alive);
      if (running && (restart || running.connected === false)) await deps.host.end(running.id);
      if (stale()) return;
      const { session } = await deps.host.ensure(chosen.id);
      const t = await terminalReady;
      if (stale()) return;
      const [url, ticket] = await Promise.all([deps.host.terminalUrl(), deps.host.ticket(session.id)]);
      if (stale()) return;
      sessionId = session.id;
      t.reset();
      socket = open(url, ticket, {
        onBytes: (bytes) => t.write(bytes),
        onReady: ({ alive, exitCode }) => {
          delay = FIRST_RETRY_MS;
          if (alive) setView({ kind: 'live' });
          else finish(exitCode);
        },
        onExit: finish,
        onClose: (code) => {
          socket = null;
          if (code === CLOSE.REPLACED) setView({ kind: 'replaced' });
          else if (ended) return;
          else if (code === CLOSE.SLOW) void connect();
          else {
            setView({ kind: 'connecting' });
            retry();
          }
        },
      });
      socket.resize(t.size());
    } catch (err) {
      if (!stale()) failed(err);
    }
  }

  function finish(code: number | null) {
    ended = true;
    setView({ kind: 'ended', code });
  }

  return {
    view,
    status,
    preset,
    lost,
    connect,
    /** Gives the session its terminal, once it has loaded. */
    attach(t: AgentTerminal) {
      terminal = t;
      gotTerminal(t);
    },
    /** The terminal could not load: nothing to show a session in. */
    refuse: (err: unknown) => {
      attempt++;
      drop();
      failed(err);
    },
    use(id: PresetId) {
      wanted = id;
      return connect();
    },
    send: (bytes: Uint8Array<ArrayBuffer>) => socket?.send(bytes),
    resize: (size: { cols: number; rows: number }) => socket?.resize(size),
    /** Asks the host how the session is; the column does it from time to time while it is on screen. */
    async check() {
      const id = sessionId;
      if (!id || ended || !socket) return;
      try {
        const s = await deps.host.status();
        if (id !== sessionId) return;
        setStatus(s);
        setLost(s.sessions.find((x) => x.id === id)?.connected === false);
      } catch {
        // The socket tells when the host is gone.
      }
    },
    /** Leaves the session running on the host. */
    dispose() {
      attempt++;
      sessionId = null;
      drop();
      terminal?.dispose();
      terminal = null;
    },
  };
}
