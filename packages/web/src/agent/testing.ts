import { vi } from 'vitest';
import type { AgentHost, AgentSession, AgentStatus, PresetId } from './host';
import type { SocketEvents, TerminalSocket } from './socket';
import type { AgentTerminal, TerminalCallbacks } from './terminal';

/** Lets promise chains and Solid's batched writes run. */
export const settle = () => new Promise<void>((r) => setTimeout(r, 0));

export function fakeStatus(over: Partial<AgentStatus> = {}): AgentStatus {
  return {
    version: '0.1.0',
    presets: [
      { id: 'claude', label: 'Claude Code', available: true, enabled: true },
      { id: 'codex', label: 'Codex', available: true, enabled: false },
    ],
    policy: { presets: { claude: true, codex: false }, access: 'write', accounts: false, ttl_s: 43_200 },
    max_sessions: 4,
    sessions: [],
    ...over,
  };
}

/** A host with sessions in memory. */
export function fakeHost(status = fakeStatus()) {
  let n = 0;
  const state = { status };
  const host = {
    status: vi.fn(async () => structuredClone(state.status)),
    setPolicy: vi.fn(async (policy: AgentStatus['policy']) => {
      state.status = { ...state.status, policy, presets: state.status.presets.map((p) => ({ ...p, enabled: policy.presets[p.id] })) };
      return policy;
    }),
    ensure: vi.fn(async (preset: PresetId) => {
      const live = state.status.sessions.find((s) => s.preset === preset && s.alive);
      if (live) return { session: live, created: false };
      const session: AgentSession = { id: `s${++n}`, preset, alive: true, exit_code: null, connected: true };
      state.status = { ...state.status, sessions: [...state.status.sessions, session] };
      return { session, created: true };
    }),
    end: vi.fn(async (id: string) => {
      state.status = { ...state.status, sessions: state.status.sessions.filter((s) => s.id !== id) };
    }),
    ticket: vi.fn(async (id: string) => `ticket-${id}`),
    terminalUrl: vi.fn(async () => 'ws://host/api/v1/terminal'),
  } satisfies AgentHost;
  return { host, state };
}

/** Sockets that the test plays the host's side of. */
export function fakeSockets() {
  const list: { url: string; ticket: string; on: SocketEvents; closed: boolean; sent: Uint8Array[]; sizes: { cols: number; rows: number }[] }[] = [];
  const open = (url: string, ticket: string, on: SocketEvents): TerminalSocket => {
    const s = { url, ticket, on, closed: false, sent: [] as Uint8Array[], sizes: [] as { cols: number; rows: number }[] };
    list.push(s);
    return { send: (b) => void s.sent.push(b), resize: (z) => void s.sizes.push(z), close: () => void (s.closed = true) };
  };
  return { list, open };
}

export function fakeTerminal() {
  const written: string[] = [];
  let cb: TerminalCallbacks | null = null;
  const terminal = {
    write: (b: Uint8Array) => void written.push(new TextDecoder().decode(b)),
    reset: vi.fn(() => void written.splice(0)),
    focus: vi.fn(),
    size: () => ({ cols: 80, rows: 24 }),
    recolor: vi.fn(),
    dispose: vi.fn(),
  } satisfies AgentTerminal;
  return {
    terminal,
    written,
    mount: async (_el: HTMLElement, callbacks: TerminalCallbacks) => {
      cb = callbacks;
      return terminal;
    },
    type: (text: string) => cb!.onInput(new TextEncoder().encode(text)),
  };
}
