import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PARENT_MARK } from './host';

const TOKEN = 'a'.repeat(64);
let dir: string;

function put(id: string, permissions: string[], backend: string) {
  const manifest = {
    manifestVersion: 1, id, displayName: id, description: '', minTerminalApi: '>=2.0.0', permissions,
    backend: { entry: 'backend.js', routes: [], services: [] },
  };
  const at = join(dir, 'node_modules', `module-${id}`);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'package.json'), JSON.stringify({ name: `module-${id}`, version: '1.0.0', profitmaker: manifest }));
  writeFileSync(join(at, 'backend.js'), backend);
  return { npmName: `module-${id}`, version: '1.0.0', enabled: true, manifest };
}

const routes = (handle: string) => `{ routes: { handle: ${handle} } }`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'pm-host-'));
  writeFileSync(join(dir, 'modules.json'), JSON.stringify({
    echo: put('echo', [], `export default { start() { return ${routes('(req) => Response.json({ path: new URL(req.url).pathname, headers: Object.fromEntries(req.headers) })')}; } };`),
    keeper: put('keeper', ['storage', 'jobs'], `export default { start(ctx) {
      ctx.jobs.every(60000, () => {});
      return ${routes("(req) => { void ctx.storage.set('last', 'kept'); return new Response('ok'); }")};
    } };`),
    prices: put('prices', ['provider'], `export default { start(ctx) {
      const prices = (exchangeId) => ({
        fetchTicker: async (symbol) => ({ symbol, last: 7, timestamp: 1790000000000 }),
        supportsWatch: (type) => type === 'ticker',
        watch: (() => { let sent = false; return async (type, symbol) => {
          if (sent) await new Promise(() => {});
          sent = true;
          return { symbol, last: 8, timestamp: 1790000000000 };
        }; })(),
      });
      const add = (id) => ctx.providers.register({ id, displayName: 'Prices', supportedExchanges: ['pricesx'], priority: 150, create: ({ exchangeId }) => prices(exchangeId) });
      const first = add('prices');
      return ${routes("(req) => { new URL(req.url).pathname.endsWith('/less') ? first.dispose() : add('more'); return new Response('ok'); }")};
    } };`),
    late: put('late', [], `export default { start() { return ${routes("(req) => { setTimeout(() => { throw new Error('nobody waits for me'); }, 0); return new Response('ok'); }")}; } };`),
  }));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const started: Array<{ kill(): void }> = [];
afterEach(() => { for (const host of started.splice(0)) host.kill(); });

/** Start the host as the Rust server does. */
async function startHost(...role: string[]) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'host.ts'), ...role], {
    env: { ...process.env, MODULES_DIR: dir }, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore',
  });
  started.push(child);
  child.stdin.write(`${TOKEN}\n`);
  child.stdin.flush();
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let out = '';
  /** The next thing that the host tells its parent. */
  const told = async (): Promise<Record<string, unknown>> => {
    for (;;) {
      const end = out.indexOf('\n');
      if (end >= 0) {
        const line = out.slice(0, end);
        out = out.slice(end + 1);
        if (line.startsWith(PARENT_MARK)) return JSON.parse(line.slice(PARENT_MARK.length));
        continue;
      }
      const { done, value } = await reader.read();
      if (done) throw new Error(`the host ended: ${out}`);
      out += decoder.decode(value, { stream: true });
    }
  };
  const { port } = await told();
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { 'x-pm-host-token': TOKEN, ...init.headers } });
  const own = (path: string, init: RequestInit = {}) => call(path, { ...init, headers: { 'x-pm-host-operator': '1', ...init.headers } });
  return { child, call, own, port, told };
}

const ask = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const PAIR = { exchange: 'pricesx', market: 'spot', symbol: 'BTC/USDT' };

describe('the providers of modules', () => {
  it('are told to the parent, which asks them through the host', async () => {
    const { own } = await startHost();
    const { providers } = await (await own('/host/state')).json();
    expect(providers).toEqual([
      expect.objectContaining({ id: 'prices', display_name: 'Prices', module_id: 'prices', priority: 150, capabilities: expect.objectContaining({ exchanges: ['pricesx'], trading: false }) }),
    ]);
    const ticker = await (await own('/providers/ticker', ask({ provider: 'prices', ...PAIR }))).json();
    expect(ticker).toMatchObject({ ...PAIR, last: 7 });
  }, 20_000);

  it('answer only the parent itself', async () => {
    const { call } = await startHost();
    for (const path of ['/providers/ticker', '/api/modules/../../providers/ticker']) {
      expect((await call(path, ask({ provider: 'prices', ...PAIR }))).status).toBe(404);
    }
  }, 20_000);

  it('are refused when no module registered them', async () => {
    const { own } = await startHost();
    for (const provider of ['ccxt', undefined]) {
      const res = await own('/providers/ticker', ask({ provider, ...PAIR }));
      expect((await res.json()).error).toMatchObject({ code: 'NO_PROVIDER' });
    }
  }, 20_000);

  it('tell the parent when they change, and a removed one ends its streams', async () => {
    const { call, own, told } = await startHost();
    const stream = await own('/providers/stream', ask({ provider: 'prices', ...PAIR, type: 'ticker' }));
    const lines = stream.text();
    await call('/api/modules/prices/more');
    expect(await told()).toEqual({ changed: true });
    await call('/api/modules/prices/less');
    expect(await told()).toEqual({ changed: true });
    const [first, last, ...rest] = (await lines).trim().split('\n').map((line) => JSON.parse(line));
    expect(first).toMatchObject({ type: 'ticker', data: { last: 8 } });
    expect(last).toMatchObject({ type: 'error', data: { code: 'UPSTREAM_UNAVAILABLE', retryable: true } });
    expect(rest).toEqual([]);
    const { providers } = await (await own('/host/state')).json();
    expect(providers.map((p: { id: string }) => p.id)).toEqual(['more']);
  }, 20_000);
});

describe('the module host', () => {
  it('answers only its parent', async () => {
    const { call, own, port } = await startHost();
    expect((await fetch(`http://127.0.0.1:${port}/host/state`)).status).toBe(403);
    expect((await call('/host/state', { headers: { 'x-pm-host-token': 'b'.repeat(64) } })).status).toBe(403);
    expect((await own('/host/state')).status).toBe(200);
  }, 20_000);

  it('keeps its state and the changes of modules for the calls that the parent makes itself', async () => {
    const { call, own } = await startHost();
    expect((await call('/host/state')).status).toBe(404);
    for (const path of ['/api/modules/echo/disable', '/api/modules/echo/disable/', '/api/modules/late/../echo/disable']) {
      expect((await call(path, { method: 'POST' })).status).not.toBe(200);
    }
    expect((await call('/api/modules/echo', { method: 'DELETE' })).status).toBe(403);
    expect((await call('/api/modules/echo/x')).status).toBe(200);
    expect((await own('/api/modules/echo/disable', { method: 'POST' })).status).toBe(200);
    expect((await call('/api/modules/echo/x')).status).toBe(404);
    expect((await own('/api/modules/echo/enable', { method: 'POST' })).status).toBe(200);
  }, 20_000);

  it('tells the state of the modules', async () => {
    const { own } = await startHost();
    const state = (await (await own('/host/state')).json()) as { modules: Array<{ id: string; dir: string; enabled: boolean }>; jobs: number };
    expect(state.jobs).toBe(1);
    expect(state.modules.map((m) => m.id)).toEqual(['echo', 'keeper', 'prices', 'late']);
    expect(state.modules[0]).toMatchObject({ enabled: true, dir: join(dir, 'node_modules', 'module-echo') });
  }, 20_000);

  it('names the caller to a module and passes no credential on', async () => {
    const { call } = await startHost();
    const res = await call('/api/modules/echo/a/b?c=1', {
      headers: { 'x-pm-user-id': 'u-1', 'x-pm-user-auth-id': 'auth-1', 'x-pm-user-role': 'admin', 'x-modules-admin-token': 'op', authorization: 'Bearer x', 'x-own': 'yes' },
    });
    const seen = (await res.json()) as { path: string; headers: Record<string, string> };
    expect(seen.path).toBe('/a/b');
    expect(seen.headers).toMatchObject({ 'x-pm-user-id': 'u-1', 'x-pm-user-auth-id': 'auth-1', 'x-own': 'yes' });
    for (const name of ['x-pm-user-role', 'x-modules-admin-token', 'x-pm-host-token', 'authorization']) expect(seen.headers).not.toHaveProperty(name);
  }, 20_000);

  it('goes on after an error of a module that nobody caught', async () => {
    const { call } = await startHost();
    expect((await call('/api/modules/late/x')).status).toBe(200);
    await Bun.sleep(300);
    expect((await call('/api/modules/late/x')).status).toBe(404);
    expect((await call('/api/modules/echo/x')).status).toBe(200);
  }, 20_000);

  it('stops at the end of stdin and saves what a module has stored', async () => {
    const { child, call } = await startHost();
    await (await call('/api/modules/keeper/x')).text();
    child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(existsSync(join(dir, 'state', 'keeper.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'state', 'keeper.json'), 'utf8'))).toEqual({ last: 'kept' });
  }, 20_000);

  it('runs no module in the role of the exchanges', async () => {
    const { child, call, own, port } = await startHost('exchanges');
    expect((await fetch(`http://127.0.0.1:${port}/exchanges/ticker`, { method: 'POST', body: '{}' })).status).toBe(403);
    expect(await (await own('/host/state')).json()).toEqual({ modules: [], providers: [], jobs: 0 });
    expect((await call('/api/modules/echo/x')).ok).toBe(false);
    const unknown = await call('/exchanges/ticker', { method: 'POST', body: JSON.stringify({ exchange: 'nosuch', market: 'spot', symbol: 'BTC/USDT' }) });
    expect(((await unknown.json()) as { error: { provider: string } }).error.provider).toBe('ccxt');
    child.stdin.end();
    expect(await child.exited).toBe(0);
  }, 20_000);

  it('does not start in a role it does not know', async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'host.ts'), 'other'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    expect(await child.exited).toBe(1);
  }, 20_000);

  it('does not start without a token', async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'host.ts')], {
      env: { ...process.env, MODULES_DIR: dir }, stdin: 'pipe', stdout: 'ignore', stderr: 'ignore',
    });
    child.stdin.write('short\n');
    child.stdin.end();
    expect(await child.exited).toBe(1);
  }, 20_000);
});
