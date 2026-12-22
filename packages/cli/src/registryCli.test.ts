import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Command } from 'commander';
import { registerRegistryCommands } from './registryCli';

type Seen = { method: string; url: string; body: unknown };
const realFetch = globalThis.fetch;
const realWrite = process.stdout.write.bind(process.stdout);
const realErr = process.stderr.write.bind(process.stderr);
let seen: Seen[] = [];
let stderr = '';

function program(): Command {
  const p = new Command().exitOverride();
  p.configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerRegistryCommands(p);
  for (const c of p.commands) {
    c.exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
    for (const s of c.commands) s.exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  }
  return p;
}

const run = (...argv: string[]) => program().parseAsync(argv, { from: 'user' });

beforeEach(() => {
  seen = [];
  stderr = '';
  process.env.PROFITMAKER_URL = 'http://x';
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
  }) as typeof fetch;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { stderr += chunk; return true; }) as typeof process.stderr.write;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.stdout.write = realWrite;
  process.stderr.write = realErr;
  process.exitCode = 0;
});

describe('CLI boolean flags (#120)', () => {
  it('sets an optional boolean to false', async () => {
    await run('dashboards', 'update', '--dashboard-id', 'd1', '--is-default', 'false');
    expect(seen).toEqual([{ method: 'POST', url: 'http://x/api/v2/commands/dashboards.update', body: { dashboard_id: 'd1', is_default: false } }]);
  });

  it('reads a bare flag as true', async () => {
    await run('dashboards', 'update', '--dashboard-id', 'd1', '--is-default');
    expect(seen[0].body).toEqual({ dashboard_id: 'd1', is_default: true });
  });

  it('keeps a schema-required boolean required', async () => {
    await expect(run('dashboards', 'delete', '--dashboard-id', 'd1')).rejects.toThrow(/--confirm/);
    expect(seen).toEqual([]);
  });

  it('refuses a value that is not a boolean', async () => {
    await run('dashboards', 'update', '--dashboard-id', 'd1', '--is-default', 'maybe');
    expect(seen).toEqual([]);
    expect(stderr).toContain('is_default');
    expect(process.exitCode).toBe(1);
  });
});

describe('CLI from the command catalog (#216)', () => {
  it('names subcommands after the catalog and parses JSON values', async () => {
    await run('widgets', 'add', '--dashboard-id', 'd1', '--type', 'chart', '--position', '{"x":1,"y":2,"width":300,"height":200}');
    expect(seen[0]).toEqual({
      method: 'POST',
      url: 'http://x/api/v2/commands/widgets.add',
      body: { dashboard_id: 'd1', type: 'chart', position: { x: 1, y: 2, width: 300, height: 200 } },
    });
  });

  it('fills defaults and keeps camelCase verbs as kebab-case', async () => {
    await run('market', 'ticker', '--exchange', 'binance', '--symbol', 'BTC/USDT');
    await run('widgets', 'list-types');
    expect(seen.map((s) => s.url)).toEqual(['http://x/api/v2/commands/market.ticker', 'http://x/api/v2/commands/widgets.listTypes']);
    expect(seen[0].body).toEqual({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' });
  });

  it('reads a number that must be one of a few', async () => {
    await run('assetfeed', 'mentions', '--coin', 'BTC', '--days', '7');
    expect(seen[0]).toEqual({ method: 'POST', url: 'http://x/api/v2/commands/assetfeed.mentions', body: { coin: 'BTC', days: 7, fresh: false } });
    await run('assetfeed', 'mentions', '--coin', 'BTC', '--days', '8');
    expect(seen).toHaveLength(1);
    expect(stderr).toContain('days');
  });

  it('leaves out the commands that take or remove a secret: those are for the terminal page', () => {
    const assetfeed = program().commands.find((c) => c.name() === 'assetfeed')!;
    expect(assetfeed.commands.map((c) => c.name())).toEqual(['mentions', 'key']);
  });

  it('sends null to clear a field', async () => {
    await run('widgets', 'update', '--widget-id', 'w1', '--group-id', 'null');
    expect(seen[0].body).toEqual({ widget_id: 'w1', group_id: null });
  });
});
