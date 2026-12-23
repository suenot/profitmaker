import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import listingPackage from '../../../../modules/listing/package.json';
import { MODULE_CATALOG, type CatalogModule } from './catalog';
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

describe('modules from an archive', () => {
  const HOST = 'https://files.example';
  const realFetch = globalThis.fetch;
  let served: Record<string, () => Response> = {};
  let asked: string[] = [];
  const good = 'export default { start() {} };';

  /** What `bun pm pack` makes, and its hash. */
  async function pack(id: string, version: string, over: { name?: string; minTerminalApi?: string; manifest?: null; backend?: string } = {}) {
    const profitmaker = {
      manifestVersion: 1, id, displayName: id, description: '', minTerminalApi: over.minTerminalApi ?? '>=2.0.0', permissions: [],
      backend: { entry: 'backend.js', routes: [], services: [] },
    };
    const pkg = { name: over.name ?? `module-${id}`, version, ...(over.manifest === null ? {} : { profitmaker }), devDependencies: { '@profitmaker/module-sdk': 'workspace:*' } };
    const bytes = await new Bun.Archive({ 'package/package.json': JSON.stringify(pkg), 'package/backend.js': over.backend ?? good }, { compress: 'gzip' }).bytes();
    return { bytes, sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex') };
  }
  const serve = (path: string, bytes: Uint8Array<ArrayBuffer>) => {
    served[HOST + path] = () => new Response(bytes);
    return HOST + path;
  };
  async function fresh(catalog: CatalogModule[] = []) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const manager = new ModuleManager(catalog);
    await manager.init();
    return manager;
  }
  const archives = () => (existsSync(join(dir, 'archives')) ? readdirSync(join(dir, 'archives')) : []);
  const onDisk = (name: string) => existsSync(join(dir, 'node_modules', name, 'package.json'));

  beforeAll(() => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      asked.push(url);
      return served[url]?.() ?? new Response('no such file', { status: 404 });
    }) as typeof fetch;
  });
  afterEach(() => {
    served = {};
    asked = [];
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it('installs from a link with no registry, and the module is there after a restart', async () => {
    const manager = await fresh();
    const url = serve('/a.tgz', (await pack('linked', '1.0.0')).bytes);
    served[`${HOST}/latest?key=secret`] = () => new Response(null, { status: 302, headers: { location: url } });
    const mod = await manager.install({ url: `${HOST}/latest?key=secret` });
    expect([mod.id, mod.npmName, mod.version, mod.error, mod.pendingRestart]).toEqual(['linked', 'module-linked', '1.0.0', undefined, undefined]);
    // The query may carry a key, and every user can read this field.
    expect(mod.sourceUrl).toBe(`${HOST}/latest`);
    expect(readFileSync(join(dir, 'modules.json'), 'utf8')).not.toContain('secret');
    expect(asked).toEqual([`${HOST}/latest?key=secret`, url]);
    expect(archives()).toHaveLength(1);

    const next = new ModuleManager([]);
    await next.init();
    expect(next.list().map((m) => [m.id, m.version, m.error])).toEqual([['linked', '1.0.0', undefined]]);
    await next.uninstall('linked');
    expect([onDisk('module-linked'), archives()]).toEqual([false, []]);
  });

  it('replaces older code only after a restart, also when the version is the same', async () => {
    const manager = await fresh();
    await manager.install({ url: serve('/1.tgz', (await pack('swap', '1.0.0')).bytes) });
    const other = await manager.install({ url: serve('/1b.tgz', (await pack('swap', '1.0.0', { backend: 'export default { start() { return; } };' })).bytes) });
    expect(other.pendingRestart).toBe(true);
    const later = await manager.install({ url: serve('/2.tgz', (await pack('swap', '2.0.0')).bytes) });
    expect([later.version, later.pendingRestart, archives().length]).toEqual(['2.0.0', true, 1]);
    const next = new ModuleManager([]);
    await next.init();
    expect(next.list().map((m) => [m.version, m.pendingRestart, m.error])).toEqual([['2.0.0', undefined, undefined]]);
  });

  it('changes nothing on disk for an archive it cannot run', async () => {
    const manager = await fresh();
    await manager.install({ url: serve('/own.tgz', (await pack('own', '1.0.0')).bytes) });
    const refused = async (path: string, bytes: Uint8Array<ArrayBuffer>) => manager.install({ url: serve(path, bytes) }).then(() => 'installed', (err: Error) => err.message);
    expect(await refused('/x1', (await pack('own', '1.0.0', { name: 'module-thief' })).bytes)).toContain('already provided by package "module-own"');
    expect(await refused('/x2', (await pack('two', '1.0.0', { name: 'module-own' })).bytes)).toContain('already installed as module "own"');
    expect(await refused('/x3', (await pack('old', '1.0.0', { minTerminalApi: '>=1.0.0' })).bytes)).toContain('was built for terminal API 1');
    expect(await refused('/x4', (await pack('flag', '1.0.0', { name: '--registry=evil' })).bytes)).toContain('invalid package name');
    expect(await refused('/x5', (await pack('path', '1.0.0/../../x')).bytes)).toContain('invalid version');
    expect(await refused('/x6', (await pack('bare', '1.0.0', { manifest: null })).bytes)).not.toBe('installed');
    expect(await refused('/x7', new TextEncoder().encode('<html>sign in</html>'))).toContain('does not lead to a module archive');
    expect(archives()).toHaveLength(1);
    expect(readdirSync(join(dir, 'node_modules')).filter((n) => !n.startsWith('.'))).toEqual(['module-own']);
  });

  it('refuses a link that is not https on any step, a missing file, and a mix of name and link', async () => {
    const manager = await fresh();
    const why = (req: Parameters<ModuleManager['install']>[0]) => manager.install(req).then(() => 'installed', (err: Error) => err.message);
    expect(await why({ url: 'http://files.example/a.tgz' })).toContain('must start with https://');
    expect(await why({ url: 'file:///etc/passwd' })).toContain('must start with https://');
    served[`${HOST}/down`] = () => new Response(null, { status: 302, headers: { location: 'http://files.example/a.tgz' } });
    expect(await why({ url: `${HOST}/down` })).toContain('must start with https://');
    expect(await why({ url: `${HOST}/none.tgz` })).toBe('files.example answered 404 for the module archive');
    expect(await why({ url: `${HOST}/none.tgz`, name: 'x' })).toContain('not both');
    expect(await why({})).toContain('give a package name or the link');
  });

  it('takes a listed module from the list, checks its hash and upgrades to it', async () => {
    const one = await pack('own2', '1.0.0');
    const two = await pack('own2', '2.0.0');
    const entry = (v: string, a: { bytes: Uint8Array<ArrayBuffer>; sha256: string }): CatalogModule => ({ name: 'module-own2', version: v, description: '', url: serve(`/own2-${v}.tgz`, a.bytes), sha256: a.sha256 });
    const first = await fresh([entry('1.0.0', one)]);
    expect((await first.install({ name: 'module-own2' })).version).toBe('1.0.0');
    // The list has nothing newer.
    expect((await first.upgrade('own2')).pendingRestart).toBeUndefined();

    const second = new ModuleManager([entry('2.0.0', two)]);
    await second.init();
    const up = await second.upgrade('own2');
    expect([up.version, up.pendingRestart, archives().length]).toEqual(['2.0.0', true, 1]);

    const changed = await fresh([{ ...entry('1.0.0', one), sha256: two.sha256 }]);
    await expect(changed.install({ name: 'module-own2', version: '1.0.0' })).rejects.toThrow('SHA-256 differs');
    expect([changed.list(), archives()]).toEqual([[], []]);
  });

  it('starts a module from npm that was refused at boot, once the list brings a fitting version', async () => {
    const two = await pack('was', '2.0.0');
    await fresh();
    writeFileSync(join(dir, 'modules.json'), JSON.stringify({ was: put('was', '>=1.0.0', good) }));
    const manager = new ModuleManager([{ name: 'module-was', version: '2.0.0', description: '', url: serve('/was.tgz', two.bytes), sha256: two.sha256 }]);
    await manager.init();
    expect(manager.list()[0]!.error).toContain('was built for terminal API 1');
    const up = await manager.upgrade('was');
    expect([up.version, up.error, up.pendingRestart]).toEqual(['2.0.0', undefined, undefined]);
  });

  it('says how to upgrade a module that came from a link', async () => {
    const manager = await fresh();
    await manager.install({ url: serve('/l.tgz', (await pack('lone', '1.0.0')).bytes) });
    await expect(manager.upgrade('lone')).rejects.toThrow('install the link of its new version');
  });
});

describe('the built-in list', () => {
  it('has the version of our own module that is in the repo', () => {
    const listing = MODULE_CATALOG.find((m) => m.name === listingPackage.name)!;
    expect(listing.version).toBe(listingPackage.version);
    expect(listing.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(listing.url).toBe(`https://github.com/suenot/profitmaker/releases/download/listing-v${listing.version}/${listing.name}-${listing.version}.tgz`);
  });
});
