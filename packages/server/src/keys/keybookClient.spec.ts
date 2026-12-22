import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { findKeybook, KeybookRefused, openKeybook } from './keybookClient';

/** A stand-in for `keybook mcp`: the entry id says how it answers. */
const PROGRAM = `#!/usr/bin/env node
const fs = require('node:fs');
const log = (x) => fs.appendFileSync(process.env.KEYBOOK_HOME + '/log', JSON.stringify(x) + '\\n');
log({ start: process.argv.slice(2), env: Object.keys(process.env) });
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
let answered = 0;
const text = (t, isError) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return say(id, { client: log({ client: params.clientInfo.name }) });
  const a = params.arguments;
  log({ tool: params.name, ...a });
  if (params.name === 'find_entries') return say(id, text(JSON.stringify([{ id: 'e1', name: 'Main', folder: 'profitmaker/binance', username: 'paper-key', has_password: true, has_notes: false, has_totp: false }])));
  const soon = Date.now() - answered < 150;
  answered = Date.now();
  if (a.id === 'rapid') return say(id, soon ? text('No secret was released: wait a moment before asking again.', true) : text('paper-secret'));
  if (a.id === 'no') return say(id, text('No secret was released: paper-secret', true));
  if (a.id === 'hang') return;
  if (a.id === 'exit') return process.exit(3);
  if (a.id === 'error') return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -1, message: 'paper-secret' } }) + '\\n');
  process.stdout.write('not json\\n');
  const out = JSON.stringify({ jsonrpc: '2.0', id, result: text('paper-secret') }) + '\\n';
  process.stdout.write(out.slice(0, 20));
  setTimeout(() => process.stdout.write(out.slice(20)), 20);
});
`;

let dir: string;
let bin: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'pm-keybook-'));
  bin = join(dir, 'keybook');
  writeFileSync(bin, PROGRAM);
  chmodSync(bin, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let open: ReturnType<typeof openKeybook> | undefined;
const start = (opts: { askMs?: number; idleMs?: number; gapMs?: number } = {}) => {
  writeFileSync(join(dir, 'log'), '');
  open = openKeybook(bin, { env: { PATH: process.env.PATH, KEYBOOK_HOME: dir, KEYBOOK_BIN: bin, API_TOKEN: 'paper-token', KEYS_MASTER_KEY: 'paper-master' }, gapMs: 0, ...opts });
  return open;
};
afterEach(() => open?.close());
const log = (): Record<string, unknown>[] => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
const starts = () => log().filter((l) => l.start).length;

describe('the keybook program', () => {
  it('lists entries and gives a secret, in one session that knows nothing of the server', async () => {
    const k = start();
    expect(await k.find('profitmaker/')).toEqual([{ id: 'e1', name: 'Main', folder: 'profitmaker/binance', username: 'paper-key', hasPassword: true, hasNotes: false }]);
    expect(await k.secret('e1', 'password', 'trade on binance, Main')).toBe('paper-secret');
    const [first, ...rest] = log();
    expect(first!.start).toEqual(['mcp']);
    expect(first!.env).toContain('KEYBOOK_HOME');
    for (const name of ['API_TOKEN', 'KEYS_MASTER_KEY', 'KEYBOOK_BIN']) expect(first!.env).not.toContain(name);
    expect(rest).toEqual([
      { client: 'profitmaker' },
      { tool: 'find_entries', query: 'profitmaker/', kind: 'login' },
      { tool: 'get_secret', id: 'e1', field: 'password', reason: 'trade on binance, Main' },
    ]);
  });

  it('tells a no from a failure, and repeats neither text', async () => {
    const k = start();
    const no = await k.secret('no', 'password', 'x').catch((e: unknown) => e);
    const failed = await k.secret('error', 'password', 'x').catch((e: unknown) => e);
    expect(no).toBeInstanceOf(KeybookRefused);
    expect(failed).not.toBeInstanceOf(KeybookRefused);
    expect(String(no) + String(failed)).not.toContain('paper-secret');
    expect(await k.secret('e1', 'password', 'x')).toBe('paper-secret');
    expect(starts()).toBe(1);
  });

  it('is started again after it stopped, after a question nobody answered and after a pause', async () => {
    const k = start({ askMs: 400, idleMs: 60 });
    await expect(k.secret('exit', 'password', 'x')).rejects.toThrow('stopped');
    // The second one waits for its turn: its time starts when it is asked.
    const [hung, next] = await Promise.allSettled([k.secret('hang', 'password', 'x'), k.secret('e1', 'password', 'x')]);
    expect(hung.status === 'rejected' && hung.reason).toBeInstanceOf(KeybookRefused);
    expect(next).toMatchObject({ value: 'paper-secret' });
    expect(starts()).toBe(3);
    await new Promise((r) => setTimeout(r, 150));
    expect(await k.secret('e1', 'password', 'x')).toBe('paper-secret');
    expect(starts()).toBe(4);
  });

  it('is not asked again sooner than it takes a question, which it answers like a no', async () => {
    const eager = start();
    await eager.secret('rapid', 'password', 'x');
    expect(await eager.secret('rapid', 'notes', 'x').catch((e: unknown) => e)).toBeInstanceOf(KeybookRefused);
    eager.close();
    const k = start({ gapMs: 200 });
    expect(await Promise.all([k.secret('rapid', 'password', 'x'), k.secret('rapid', 'notes', 'x')])).toEqual(['paper-secret', 'paper-secret']);
  });

  it('that cannot start is a failure, not a no', async () => {
    const error = await openKeybook(join(dir, 'missing'), { env: {} }).find('x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(KeybookRefused);
  });

  it('is found by its setting, else on the PATH; a wrong setting is not replaced by a guess', () => {
    expect(findKeybook({ KEYBOOK_BIN: bin })).toBe(bin);
    expect(findKeybook({ PATH: `relative:${dir}` })).toBe(bin);
    expect(findKeybook({ PATH: dir, KEYBOOK_BIN: join(dir, 'missing') })).toBeNull();
    expect(findKeybook({ PATH: dir, KEYBOOK_BIN: 'keybook' })).toBeNull();
  });
});
