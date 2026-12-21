/**
 * A stand-in for the agent host (repo profitmaker-agent) in the `agent` run:
 * the same HTTP API and terminal WebSocket, with a tiny scripted terminal in
 * place of Claude Code. It announces itself the way the host does
 * (PROFITMAKER_HOME/agent/host.json with a key of this run), checks the dock
 * token and the origin of the page, and asks the server for an agent token
 * with its key, so the server's side of that contract runs for real.
 *
 * The scripted agent knows three commands: `focus` prints what ui.getFocus
 * answers, `propose buy|sell` proposes a paper order and prints how it ended,
 * `exit` ends the session.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerWebSocket } from 'bun';

type PresetId = 'claude' | 'codex';

interface Policy {
  presets: Record<PresetId, boolean>;
  access: 'read' | 'write';
  accounts: boolean;
  ttl_s: number;
}

interface Session {
  id: string;
  preset: PresetId;
  created_ts_us: number;
  token: string;
  token_expires_ts_us: number;
  policy: Policy;
  exit_code: number | null;
  /** Everything printed so far: a page that opens the session again gets it first. */
  screen: string;
  line: string;
  viewer: ServerWebSocket<Viewer> | null;
}

interface Viewer {
  session: Session | null;
}

export interface AgentHostStub {
  url: string;
  stop(): void;
}

const nowUs = () => Date.now() * 1000;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const LABELS: Record<PresetId, string> = { claude: 'Claude Code', codex: 'Codex' };

export function startAgentHost(opts: { home: string; serverUrl: string }): AgentHostStub {
  const key = randomBytes(32).toString('base64url');
  // The page is served by the terminal server, so that is its origin.
  const origin = opts.serverUrl;
  const sessions = new Map<string, Session>();
  const tickets = new Map<string, { session: Session; until: number }>();
  let policy: Policy = { presets: { claude: true, codex: false }, access: 'write', accounts: true, ttl_s: 43_200 };

  const cors = {
    'access-control-allow-origin': origin,
    vary: 'Origin',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE',
  };
  const answer = (body: unknown, status = 200) =>
    status === 204 ? new Response(null, { status, headers: cors }) : Response.json(body, { status, headers: { ...cors, 'cache-control': 'no-store' } });
  const refuse = (status: number, code: string, message: string) => answer({ error: { code, message } }, status);

  const dockTokenValid = (header: string | null) => {
    const m = /^Bearer (\d{1,16})\.([\w-]{43})$/.exec(header ?? '');
    return !!m && Number(m[1]) > nowUs() && same(m[2]!, createHmac('sha256', key).update(`dock:${m[1]}`).digest('base64url'));
  };

  async function call(path: string, token: string, body: unknown): Promise<Record<string, any>> {
    const res = await fetch(opts.serverUrl + path, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const answered = (await res.json()) as Record<string, any>;
    if (!res.ok) throw new Error(answered.error?.message ?? `the server answered ${res.status}`);
    return answered;
  }
  const command = (s: Session, name: string, input: unknown) => call(`/api/v2/commands/${name}`, s.token, input);

  // ---- the scripted agent ----
  function print(s: Session, text: string) {
    s.screen += text;
    s.viewer?.sendBinary(Buffer.from(text));
  }

  const PROMPTS: Record<string, (s: Session) => Promise<string>> = {
    async focus(s) {
      // A page command answers {ok, command_id, data}, a server command its result.
      const f = (await command(s, 'ui.getFocus', {})).data;
      const range = f.chart?.range;
      return [`widget ${f.widget?.type}`, `market ${f.group?.exchange} ${f.group?.market} ${f.group?.symbol}`, `chart ${f.chart?.timeframe}`,
        `range ${range && range.from_ts_us < range.to_ts_us ? 'known' : 'missing'}`].join('; ');
    },
    'propose buy': (s) => propose(s, 'buy'),
    'propose sell': (s) => propose(s, 'sell'),
  };

  async function propose(s: Session, side: 'buy' | 'sell') {
    const { accounts } = await command(s, 'accounts.list', {});
    const p = await command(s, 'orders.propose', {
      account_id: accounts[0].id, exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side, type: 'market', amount: 0.001,
      note: 'The price held above the last low twice.', wait_s: 60,
    });
    return `proposal ${p.status}${p.order ? `, order ${p.order.id}` : ''}`;
  }

  async function run(s: Session, line: string) {
    if (line === 'exit') {
      s.exit_code = 0;
      s.viewer?.send(JSON.stringify({ op: 'exit', code: 0 }));
      return;
    }
    const prompt = PROMPTS[line];
    const said = prompt ? await prompt(s).catch((err: unknown) => `failed: ${err instanceof Error ? err.message : err}`) : `unknown: ${line}`;
    print(s, `${said}\r\n> `);
  }

  function type(s: Session, data: string) {
    // Keys only: an escape sequence (an arrow, a focus report) is not text.
    if (s.exit_code !== null || data.startsWith('\x1b')) return;
    for (const c of data) {
      if (c === '\r') {
        const line = s.line.trim();
        s.line = '';
        print(s, '\r\n');
        void run(s, line);
      } else if (c >= ' ' && c !== '\x7f') {
        s.line += c;
        print(s, c);
      }
    }
  }

  // ---- the API ----
  const view = (s: Session) => ({
    id: s.id, preset: s.preset, created_ts_us: s.created_ts_us, alive: s.exit_code === null, exit_code: s.exit_code, viewers: s.viewer ? 1 : 0,
    access: s.policy.access, accounts: s.policy.accounts, token_expires_ts_us: s.token_expires_ts_us, connected: s.exit_code === null ? true : null,
  });

  async function startSession(preset: PresetId): Promise<Session> {
    const granted = await call('/api/v2/agent/tokens', key, { access: policy.access, accounts: policy.accounts, ttl_s: policy.ttl_s });
    const s: Session = {
      id: crypto.randomUUID(), preset, created_ts_us: nowUs(), token: granted.token, token_expires_ts_us: granted.expires_ts_us,
      policy, exit_code: null, screen: '', line: '', viewer: null,
    };
    sessions.set(s.id, s);
    print(s, 'Scripted agent ready.\r\n> ');
    return s;
  }

  async function api(req: Request, path: string): Promise<Response> {
    const route = `${req.method} ${path}`;
    if (route === 'GET /api/v1/status') {
      const presets = (['claude', 'codex'] as const).map((id) => ({ id, label: LABELS[id], available: id === 'claude', enabled: policy.presets[id] }));
      return answer({ version: '0.0.0-e2e', presets, policy, max_sessions: 4, sessions: [...sessions.values()].map(view) });
    }
    if (route === 'PUT /api/v1/policy') return answer((policy = (await req.json()) as Policy));
    if (route === 'POST /api/v1/sessions/ensure') {
      const { preset } = (await req.json()) as { preset: PresetId };
      if (!policy.presets[preset]) return refuse(403, 'PRESET_DISABLED', `${LABELS[preset]} is switched off`);
      const live = [...sessions.values()].find((s) => s.preset === preset && s.exit_code === null);
      return answer({ session: view(live ?? (await startSession(preset))), created: !live }, live ? 200 : 201);
    }
    const m = /^\/api\/v1\/sessions\/([\w-]+)(\/tickets)?$/.exec(path);
    const s = m && sessions.get(m[1]!);
    if (s && req.method === 'POST' && m[2]) {
      const ticket = randomBytes(24).toString('base64url');
      tickets.set(ticket, { session: s, until: Date.now() + 30_000 });
      return answer({ ticket, expires_ts_us: nowUs() + 30_000_000 }, 201);
    }
    if (s && req.method === 'DELETE' && !m[2]) {
      sessions.delete(s.id);
      s.viewer?.close(4404, 'ended');
      return answer(null, 204);
    }
    return refuse(404, 'NOT_FOUND', 'no such path or session');
  }

  const server = Bun.serve<Viewer>({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req, srv) {
      const { pathname } = new URL(req.url);
      if (req.headers.get('origin') !== origin) return new Response('origin', { status: 403 });
      if (req.method === 'OPTIONS') return answer(null, 204);
      if (pathname === '/api/v1/terminal') return srv.upgrade(req, { data: { session: null } }) ? undefined : new Response('upgrade', { status: 426 });
      if (!dockTokenValid(req.headers.get('authorization'))) return refuse(401, 'UNAUTHORIZED', 'the dock token is wrong or too old');
      try {
        return await api(req, pathname);
      } catch (err) {
        return refuse(500, 'INTERNAL', err instanceof Error ? err.message : String(err));
      }
    },
    websocket: {
      message(ws, msg) {
        const s = ws.data.session;
        if (typeof msg !== 'string') {
          if (s) type(s, msg.toString('utf8'));
          return;
        }
        const frame = JSON.parse(msg) as { op: string; ticket?: string; data?: string };
        if (s) {
          if (frame.op === 'input') type(s, frame.data ?? '');
          return;
        }
        const held = tickets.get(frame.ticket ?? '');
        tickets.delete(frame.ticket ?? '');
        if (frame.op !== 'auth' || !held || held.until < Date.now()) return ws.close(4401, 'the ticket is used or too old');
        ws.data.session = held.session;
        held.session.viewer?.close(4409, 'open in another window');
        held.session.viewer = ws;
        ws.sendBinary(Buffer.from(held.session.screen));
        ws.send(JSON.stringify({ op: 'ready', session_id: held.session.id, preset: held.session.preset, alive: held.session.exit_code === null, exit_code: held.session.exit_code }));
      },
      close(ws) {
        if (ws.data.session?.viewer === ws) ws.data.session.viewer = null;
      },
    },
  });

  const url = `http://127.0.0.1:${server.port}`;
  const dir = join(opts.home, 'agent');
  const file = join(dir, 'host.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ url, key, version: '0.0.0-e2e', started_ts_us: nowUs() }), { mode: 0o600 });
  chmodSync(file, 0o600);
  return {
    url,
    stop() {
      rmSync(file, { force: true });
      // Not awaited: it does not settle once the server has closed a WebSocket itself (Bun 1.3).
      void server.stop(true);
    },
  };
}
