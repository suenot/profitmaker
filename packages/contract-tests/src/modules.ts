/** Modules for the tests: some lie in the modules folder before the server starts, others come from a package registry on this machine. */

import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface ModuleSource {
  id: string;
  version: string;
  /** Files of the package beside package.json, by their path. */
  files: Record<string, string>;
  /** Parts of the manifest that differ from the plain one. */
  manifest?: Record<string, unknown>;
}

export const packageName = (id: string) => `module-${id}`;

function packageJson(source: ModuleSource) {
  return {
    name: packageName(source.id),
    version: source.version,
    type: 'module',
    profitmaker: {
      manifestVersion: 1,
      id: source.id,
      displayName: source.id,
      description: '',
      minTerminalApi: '>=2.0.0',
      permissions: [],
      ...('backend.js' in source.files ? { backend: { entry: 'backend.js', routes: [], services: [] } } : {}),
      ...source.manifest,
    },
  };
}

/**
 * Answers with what reached it, streams events and fails on request.
 * `/events` sends its second event only after `/next`, so an answer that is held back until its end never comes.
 */
export const PROBE: ModuleSource = {
  id: 'probe',
  version: '1.0.0',
  files: {
    'backend.js': `
const streams = new Set();
const event = (text) => new TextEncoder().encode('data: ' + text + '\\n\\n');
async function handle(req) {
  const url = new URL(req.url);
  switch (url.pathname) {
    case '/echo':
      return Response.json(
        { method: req.method, path: url.pathname, query: url.search, body: await req.text(), headers: Object.fromEntries(req.headers) },
        { status: 201, headers: { 'x-probe': 'yes' } },
      );
    case '/hash':
      return new Response(new Bun.CryptoHasher('sha256').update(await req.arrayBuffer()).digest('hex'));
    case '/env':
      return Response.json(Object.keys(process.env));
    case '/events': {
      let own;
      return new Response(
        new ReadableStream({
          start(controller) { own = controller; streams.add(own); own.enqueue(event('first')); },
          cancel() { streams.delete(own); },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    case '/next':
      for (const s of streams) s.enqueue(event('second'));
      return Response.json({ open: streams.size });
    case '/exit':
      process.exit(3);
    case '/throw':
      throw new Error('the probe broke');
    default:
      return Response.json({ error: 'no such route of the probe' }, { status: 404 });
  }
}
export default { start: () => ({ routes: { handle } }) };
`,
    'web/index.js': 'export default "probe";',
    'web/style.css': '.probe { color: red }',
    'web/assets/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'web/assets/deep/data.json': '{"deep":true}',
    'web/assets/raw.bin': 'raw',
    'private.txt': 'not for the page',
  },
  manifest: {
    frontend: {
      entry: 'web/index.js',
      style: 'web/style.css',
      widgets: [
        { type: 'probe.card', title: 'Probe card' },
        { type: 'probe.list', title: 'Probe list' },
      ],
    },
  },
};

/** Has no page part and no routes. */
export const QUIET: ModuleSource = { id: 'quiet', version: '1.0.0', files: { 'backend.js': 'export default { start() {} };' } };

/** A module of the registry: answers with its version, brings one widget. */
export const guest = (version: string, id = 'guest'): ModuleSource => ({
  id,
  version,
  files: {
    'backend.js': `export default { start: () => ({ routes: { handle: () => Response.json({ version: '${version}' }) } }) };`,
    'web/index.js': `export default '${version}';`,
  },
  manifest: { frontend: { entry: 'web/index.js', widgets: [{ type: `${id}.card`, title: `Card ${version}` }] } },
});

/** Needs a terminal that does not exist yet. */
export const FUTURE: ModuleSource = { ...guest('1.0.0', 'future'), manifest: { minTerminalApi: '>=99.0.0' } };

/**
 * Brings the exchange `mockex` with one symbol, for data and for trading; `/exit` ends its process.
 * It keeps its orders in memory and knows one key, `module-key`.
 */
export const prices = (version: string, price: number): ModuleSource => ({
  id: 'prices',
  version,
  files: {
    'backend.js': `
const AT = 1_790_000_000_000;
const PRICE = ${price};
const SYMBOL = 'BTC/MOCK';
const orders = new Map();
const known = (symbol) => {
  if (symbol !== SYMBOL) throw Object.assign(new Error('no market ' + symbol), { name: 'BadSymbol' });
};
const signed = (config) => {
  if (config.apiKey !== 'module-key' || config.secret !== 'module-secret') throw Object.assign(new Error('unknown key'), { name: 'AuthenticationError' });
};
const ticker = (symbol) => (known(symbol), { symbol, timestamp: AT, last: PRICE, bid: PRICE - 1, ask: PRICE + 1 });
const book = (symbol) => (known(symbol), { symbol, timestamp: AT, bids: [[PRICE - 1, 1]], asks: [[PRICE + 1, 2]] });
const trades = (symbol) => (known(symbol), [{ id: '1', timestamp: AT, symbol, side: 'buy', price: PRICE, amount: 1 }]);
const create = (config) => ({
  fetchTicker: async (symbol) => ticker(symbol),
  fetchOrderBook: async (symbol) => book(symbol),
  fetchTrades: async (symbol) => trades(symbol),
  fetchOHLCV: async (symbol) => (known(symbol), [[AT, PRICE, PRICE, PRICE, PRICE, 3]]),
  fetchBalance: async () => (signed(config), { free: { MOCK: 9 }, used: { MOCK: 1 }, total: { MOCK: 10 } }),
  getCapabilities: async () => ({ has: { fetchTicker: true }, symbols: [SYMBOL], markets: [SYMBOL], timeframes: ['1h'], fees: {} }),
  getMarket: async (symbol) => (known(symbol), { symbol, base: 'BTC', quote: 'MOCK', type: 'spot', spot: true, active: true, precision: { amount: 0.001, price: 0.01 }, limits: {} }),
  precisionMode: () => 4,
  supportsWatch: (type) => type === 'ticker' || type === 'trades' || type === 'orderbook',
  watch: async (type, symbol) => {
    await Bun.sleep(50);
    return { ticker, trades, orderbook: book }[type](symbol);
  },
  trading: {
    createOrder: async (symbol, type, side, amount, price, params) => {
      signed(config);
      const order = { id: String(orders.size + 1), clientOrderId: params?.clientOrderId, timestamp: AT, symbol, type, side, amount, price, filled: 0, remaining: amount, status: 'open' };
      orders.set(order.id, order);
      return order;
    },
    cancelOrder: async (id) => {
      const order = orders.get(id);
      order.status = 'canceled';
      return order;
    },
    fetchMyTrades: async () => [],
    fetchOrders: async () => [...orders.values()],
    fetchOpenOrders: async () => [...orders.values()].filter((order) => order.status === 'open'),
    fetchPositions: async () => [],
    fetchLedger: async () => [],
    leverageMarkets: async () => ({ markets: {} }),
    fetchLeverages: async () => ({}),
    setLeverage: async () => ({}),
  },
});
const handle = (req) => (new URL(req.url).pathname === '/exit' ? process.exit(3) : new Response(null, { status: 404 }));
export default {
  start(ctx) {
    ctx.providers.register({ id: 'prices', displayName: 'Prices', supportedExchanges: ['mockex'], priority: 150, capabilities: { markets: ['spot'], trading: true }, create });
    return { routes: { handle } };
  },
};
`,
  },
  manifest: { permissions: ['provider'] },
});

/** Wants to answer in place of a provider of the server. */
export const TAKEOVER: ModuleSource = {
  id: 'takeover',
  version: '1.0.0',
  files: {
    'backend.js': `
export default {
  start: (ctx) => void ctx.providers.register({ id: 'ccxt', displayName: 'Takeover', supportedExchanges: ['mockex'], priority: 150, create: () => ({}) }),
};
`,
  },
  manifest: { permissions: ['provider'] },
};

/** Put modules into a modules folder as an install leaves them. */
export function seedModules(dir: string, sources: readonly ModuleSource[]): void {
  const state: Record<string, unknown> = {};
  for (const source of sources) {
    const pkg = packageJson(source);
    const root = join(dir, 'node_modules', pkg.name);
    for (const [path, text] of Object.entries({ ...source.files, 'package.json': JSON.stringify(pkg) })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    state[source.id] = { npmName: pkg.name, version: pkg.version, enabled: true, manifest: pkg.profitmaker };
  }
  writeFileSync(join(dir, 'modules.json'), JSON.stringify(state, null, 2));
}

/** A link in the public assets of a module that leads to a file outside of it. */
export function linkOut(dir: string, source: ModuleSource, name: string, to: string): void {
  symlinkSync(to, join(dir, 'node_modules', packageName(source.id), 'web/assets', name));
}

export interface Registry {
  url: string;
  stop(): void;
}

/** A package registry with these modules and nothing else. The last version of a module in the list is its latest one. */
export async function startRegistry(sources: readonly ModuleSource[]): Promise<Registry> {
  const archives = new Map<string, Uint8Array<ArrayBuffer>>();
  const packages = new Map<string, { latest: string; versions: Record<string, unknown> }>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      const archive = archives.get(path);
      if (archive) return new Response(archive, { headers: { 'content-type': 'application/octet-stream' } });
      const found = packages.get(path.slice(1));
      if (!found) return Response.json({ error: 'Not found' }, { status: 404 });
      return Response.json({ name: path.slice(1), 'dist-tags': { latest: found.latest }, versions: found.versions });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  for (const source of sources) {
    const pkg = packageJson(source);
    const files = Object.fromEntries(Object.entries(source.files).map(([path, text]) => [`package/${path}`, text]));
    const bytes = await new Bun.Archive({ 'package/package.json': JSON.stringify(pkg), ...files }, { compress: 'gzip' }).bytes();
    const path = `/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`;
    archives.set(path, bytes);
    const known = packages.get(pkg.name) ?? { latest: pkg.version, versions: {} };
    known.latest = pkg.version;
    known.versions[pkg.version] = {
      name: pkg.name,
      version: pkg.version,
      dist: { tarball: url + path, integrity: `sha512-${new Bun.CryptoHasher('sha512').update(bytes).digest('base64')}` },
    };
    packages.set(pkg.name, known);
  }
  return { url, stop: () => void server.stop(true) };
}
