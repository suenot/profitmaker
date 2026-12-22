import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModuleManager, terminalApiMismatch } from './manager';

/** Installed modules on disk, as `bun add` leaves them. */
let dir: string;
let before: string | undefined;

function put(id: string, minTerminalApi: string, backend: string, over: Record<string, unknown> = {}, version = '1.0.0') {
  const npmName = `module-${id}`;
  const manifest = {
    manifestVersion: 1, id, displayName: id, description: '', minTerminalApi, permissions: [],
    backend: { entry: 'backend.js', routes: [], services: [] },
  };
  const at = join(dir, 'node_modules', npmName);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'package.json'), JSON.stringify({ name: npmName, version, profitmaker: manifest }));
  writeFileSync(join(at, 'backend.js'), backend);
  return { npmName, version, enabled: true, manifest, ...over };
}

const saved = () => JSON.parse(readFileSync(join(dir, 'modules.json'), 'utf8')) as Record<string, { error?: string; pendingRestart?: boolean }>;

beforeAll(() => {
  before = process.env.MODULES_DIR;
  dir = mkdtempSync(join(tmpdir(), 'pm-modules-'));
  process.env.MODULES_DIR = dir;
});
afterAll(() => {
  if (before === undefined) delete process.env.MODULES_DIR;
  else process.env.MODULES_DIR = before;
  rmSync(dir, { recursive: true, force: true });
});

describe('terminalApiMismatch', () => {
  const of = (minTerminalApi: string) => terminalApiMismatch({ id: 'x', minTerminalApi });
  it('admits ranges that start at the API of this terminal', () => {
    for (const range of ['>=2.0.0', '^2.0.0', '2.x', '2.0.0']) expect(of(range)).toBeNull();
  });
  it('refuses a module of API 1, also behind an open range', () => {
    for (const range of ['>=1.0.0', '>=1.5.0', '*']) expect(of(range)).toContain('was built for terminal API 1');
    expect(of('^1.0.0')).toContain('requires terminal API ^1.0.0');
  });
  it('refuses a module that needs a later API', () => {
    expect(of('>=3.0.0')).toContain('requires terminal API >=3.0.0');
  });
});

describe('ModuleManager at boot', () => {
  it('does not run a module of API 1, and a failing module does not take the others down', async () => {
    const g = globalThis as { ran?: string[] };
    g.ran = [];
    writeFileSync(join(dir, 'modules.json'), JSON.stringify({
      old: put('old', '>=1.0.0', "globalThis.ran.push('old'); export default { start(ctx) { ctx.io.emit('status'); } };"),
      broken: put('broken', '>=2.0.0', "export default { start() { throw new Error('no config'); } };"),
      good: put('good', '>=2.0.0', "globalThis.ran.push('good'); export default { start() {} };", { pendingRestart: true, error: 'no network last time' }),
    }));
    const manager = new ModuleManager();
    await manager.init();
    expect(g.ran).toEqual(['good']);
    const by = Object.fromEntries(manager.list().map((m) => [m.id, m]));
    expect(by.old!.error).toContain('was built for terminal API 1');
    expect(by.broken!.error).toBe('no config');
    expect(by.good!.error).toBeUndefined();
    expect(by.good!.pendingRestart).toBeUndefined();
    delete g.ran;
  });
});

describe('ModuleManager.upgrade', () => {
  /** The files an upgrade leaves, without a registry. */
  const upgrades = (manager: ModuleManager, files: () => void) => Object.assign(manager, { runPackageManager: async () => files() });
  const good = 'export default { start() {} };';

  it('starts a module that was refused at boot as soon as a fitting version is there', async () => {
    writeFileSync(join(dir, 'modules.json'), JSON.stringify({ up: put('up', '>=1.0.0', good) }));
    const manager = new ModuleManager();
    await manager.init();
    expect(manager.list()[0]!.error).toContain('was built for terminal API 1');
    upgrades(manager, () => void put('up', '>=2.0.0', good, {}, '2.0.0'));
    const after = await manager.upgrade('up');
    expect([after.version, after.manifest.minTerminalApi, after.error, after.pendingRestart]).toEqual(['2.0.0', '>=2.0.0', undefined, undefined]);
  });

  it('waits for a restart when the old code already ran', async () => {
    writeFileSync(join(dir, 'modules.json'), JSON.stringify({ ran: put('ran', '>=2.0.0', good) }));
    const manager = new ModuleManager();
    await manager.init();
    upgrades(manager, () => void put('ran', '>=3.0.0', good, {}, '2.0.0'));
    expect((await manager.upgrade('ran')).pendingRestart).toBe(true);
    const next = new ModuleManager();
    await next.init();
    expect(next.list()[0]!.error).toContain('requires terminal API >=3.0.0');
  });

  it('keeps the error when there is no newer version', async () => {
    writeFileSync(join(dir, 'modules.json'), JSON.stringify({ same: put('same', '>=1.0.0', good) }));
    const manager = new ModuleManager();
    await manager.init();
    upgrades(manager, () => undefined);
    expect((await manager.upgrade('same')).error).toContain('was built for terminal API 1');
  });
});

describe('ModuleManager.blame', () => {
  it('stops the module an uncaught error came from, and keeps the error on record', async () => {
    writeFileSync(join(dir, 'modules.json'), JSON.stringify({
      late: put('late', '>=2.0.0', "export default { start() { globalThis.lateFail = () => { throw new Error('stream lost'); }; }, stop() { globalThis.lateStopped = true; } };"),
      calm: put('calm', '>=2.0.0', 'export default { start() {} };'),
    }));
    const manager = new ModuleManager();
    await manager.init();
    const g = globalThis as { lateFail?: () => void; lateStopped?: boolean };
    let thrown: unknown;
    try {
      g.lateFail!();
    } catch (err) {
      thrown = err;
    }
    expect(manager.blame(thrown)).toBe('late');
    await manager.disable('calm'); // the queue has run the stop by now
    expect(g.lateStopped).toBe(true);
    expect(manager.list().find((m) => m.id === 'late')!.error).toBe('stopped after an error it did not catch: stream lost');
    expect(saved().late!.error).toContain('stream lost');
    expect(saved().calm!.error).toBeUndefined();
    delete g.lateFail;
    delete g.lateStopped;
  });
  it('leaves an error of the server itself alone', () => {
    const manager = new ModuleManager();
    expect(manager.blame(new Error('ours'))).toBeNull();
    expect(manager.blame('text')).toBeNull();
  });
});
