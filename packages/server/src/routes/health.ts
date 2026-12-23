import { Elysia } from 'elysia';
import { repos } from '../db';
import { getEgressIp, recentEgressIps } from '../services/egressIp';
import { isDemoMode } from '../providers';
import { RELEASE_VERSION } from '../version';

const startedAt = Date.now();
const ccxtPkg = await Bun.file(Bun.resolveSync('ccxt/package.json', import.meta.dir)).json() as {
  version: string;
};

export const healthRoutes = new Elysia({ prefix: '/health' })
  .get('/', async () => ({
    status: 'ok',
    timestamp: new Date().toISOString(),
    // The release (root package.json), the same number as the CHANGELOG and the tag.
    version: RELEASE_VERSION,
    // CCXT 4.5.74's ESM runtime constant was published as 4.5.73. The package
    // manifest is the installed-version source of truth and matches the lockfile.
    ccxtVersion: ccxtPkg.version,
    uptime: Math.floor((Date.now() - startedAt) / 1000),
    db: await repos.ping(),
    // True when the server runs on invented data and paper accounts (PROFITMAKER_DEMO).
    demo: isDemoMode(),
  }))

  // Intentionally public: the egress IP is the source address exchanges already
  // see on every outgoing request — not a secret — and users configuring an API
  // key IP whitelist need it. (The index.ts auth gate only covers /api/* and
  // /ws/*.) `ip` is null while the resolve is unknown/in flight.
  // `recent` has every address of the last 24 hours: behind a NAT pool a key needs them all.
  .get('/egress-ip', async () => ({ ip: await getEgressIp(), recent: recentEgressIps() }));
