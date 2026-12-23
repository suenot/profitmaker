import { Elysia } from 'elysia';
import { existsSync } from 'fs';
import { join, extname } from 'path';
import { createHash } from 'node:crypto';

import { healthRoutes } from './routes/health';
import { runtimeRoutes, readRuntimeMode } from './routes/runtime';
import { hostAllowed, initPageToken, isPageToken, localConfigResponse, loopbackListenHost } from './local';
import { createRemoteMcp } from './services/remoteMcp';
import { initAgentHost } from './services/agentHost';
import { agentRoutes } from './routes/agent';
import { configuredApiToken } from './services/apiToken';
import { repos } from './db';
import { setFootprints, tradeQueries } from './market/queries';
import { emitStateChanged } from './services/stateEvents';
import { ConditionalEngine, setConditionalEngine, toConditionalOrder } from './services/conditional';
import { endGrant, longestWithoutSignInUs, sweepGrants } from './services/standingGrants';
import type { Market } from '@profitmaker/types/contract';
import { profitmakerHome } from './db';
import { v2Routes } from './routes/v2';
import { commandRoutes } from './commands/routes';
import { setInternalHandler } from './commands/internal';
import { toContractEvent } from './commands/mappers';
import { ContractError, StreamHub, loadRemoteProviders, marketRegistry, setRemoteProviders } from './market';
import { apiErrorSchema } from '@profitmaker/types/contract';
import { createStreamSocket, STREAM_PATH, userTopic, type StreamIdentity, type StreamSocketData } from './market/socket';
import { authRoutes } from './routes/auth';
import { moduleRoutes, moduleAssetRoutes } from './routes/modules';
import { moduleManager } from './modules/manager';
import { authGate } from './middleware/authGate';
import { apiCors, browserOrigins } from './middleware/cors';
import { isDemoMode, registerBuiltinProviders } from './providers';
import { RELEASE_VERSION } from './version';
import { cleanupCache } from './services/ccxtCache';
import { holdSignIn, sweepCredentialCache } from './services/authAccounts';
import { startKeySources } from './keys/registry';
import { ownerFromKey, type KeyOwner } from './keys/types';
import { sweepLoginThrottle } from './services/loginThrottle';
import { warmEgressIp } from './services/egressIp';
import { validateSession, sweepExpiredSessions } from './services/auth';
import { matchesApiToken } from './services/apiToken';
import { getBootstrapUser } from './services/bootstrapUser';
import { getSsoUserFromToken } from './services/ssoAuth';
import { setStateEventsV2 } from './services/stateEvents';
import { setUiCommandsV2, resolveUiCommand } from './services/uiCommands';
import { databaseTarget } from './db';
import { usageMeter } from './services/usageMeter';
import { userSecretsKey } from './services/userSecretsConfig';

const PORT = Number(process.env.PORT) || 3001;
// local | cloud | selfhost (GET /api/runtime). Read now so a typo stops the start.
const RUNTIME_MODE = readRuntimeMode();
// A malformed setting stops the server here, not the first order.
longestWithoutSignInUs();
// The address the server listens on. Unset: every interface (Docker publishes
// the port). 127.0.0.1 keeps the server off the
// network, for a reverse proxy on the same host or the browser tests.
const LOCAL = RUNTIME_MODE === 'local';
// The local page's own token (state/env): it alone trades; `profitmaker open` hands it to the owner's page.
initPageToken(process.env, LOCAL);
// What this server seals user secrets with (services/userSecrets.ts). A malformed key stops the start.
userSecretsKey(process.env);
// Where exchange accounts and their keys are kept (keys/registry.ts). Anything wrong in its settings stops the start.
await startKeySources(process.env, {
  repos,
  installOwner: async () => (LOCAL ? { userId: (await getBootstrapUser()).id, ssoUserId: null } : null),
});
// The local agent host announces itself in PROFITMAKER_HOME/agent/host.json (services/agentHost.ts).
initAgentHost(LOCAL ? profitmakerHome(process.env) : null);
// Its tool calls go to this server's own command route with the caller's token.
const remoteMcp = createRemoteMcp({ selfUrl: `http://127.0.0.1:${PORT}` });
// Local mode listens on loopback only (refusing anything else); other modes listen where LISTEN_HOST says.
const LISTEN_HOST = LOCAL ? loopbackListenHost(process.env.LISTEN_HOST) : process.env.LISTEN_HOST || undefined;
// The web client this server can serve: STATIC_DIR, else (local mode) the pinned build in PROFITMAKER_HOME/app/web, else this repo's SolidJS build.
const STATIC_DIR =
  process.env.STATIC_DIR ||
  (LOCAL && existsSync(join(profitmakerHome(process.env), 'app', 'web')) ? join(profitmakerHome(process.env), 'app', 'web') : join(import.meta.dir, '../../web/dist'));

// Browser origins allowed to reach the API and the stream. Unset ⇒ local dev
// origins only; a deployed terminal MUST set ALLOWED_ORIGINS to the public
// origin(s) its client is served from.
const { origins: BROWSER_ORIGINS, fromEnv: ORIGINS_FROM_ENV } = browserOrigins(process.env.ALLOWED_ORIGINS, PORT);

const streamOperationCode = (dataType: string): string =>
  `terminal.market.${dataType.replace(/[^a-zA-Z0-9_-]/g, '_')}_stream`;

const streamChannelHash = (exchangeId: string, symbol: string, dataType: string, timeframe?: string): string =>
  createHash('sha256')
    .update(`${exchangeId.toLowerCase()}:${symbol.toUpperCase()}:${dataType.toLowerCase()}:${timeframe ?? ''}`)
    .digest('hex');

/**
 * Replace the body of any 500 that escapes a route.
 *
 * Elysia renders an unhandled throw as status 500 with `error.message` as the
 * body — which is how a Postgres unique-violation ("duplicate key value violates
 * unique constraint ...") or a connection string reaches the client verbatim.
 *
 * This runs at the transport boundary rather than as a root `.onError` on
 * purpose: an Elysia error hook registered on the root instance takes precedence
 * over every per-route handler in the merged chain, so a root hook would
 * silently disable domain error mapping (ccxt → 404/400) across the whole app.
 * Here, anything a route mapped deliberately — 400, 404, 502 — passes through
 * untouched, and only unhandled failures are flattened. Response headers are
 * carried over so CORS still applies to the sanitized error.
 */
async function sanitizeServerError(res: Response, req: Request): Promise<Response> {
  if (res.status !== 500) return res;

  let detail = await res.clone().text();
  // A failed drizzle query renders its BOUND PARAMS into the message, and for a
  // session lookup that includes the caller's bearer token — so scrub the
  // presented credential before it reaches the log, and cap the length.
  const bearer = req.headers.get('authorization')?.replace(/^Bearer /, '').trim();
  if (bearer) detail = detail.split(bearer).join('<redacted-token>');
  const pathname = new URL(req.url).pathname;
  console.error(`[error] ${req.method} ${pathname}: ${detail.slice(0, 2000)}`);
  // v2 answers keep the contract shape (ApiError) even when sanitized.
  const body = pathname.startsWith('/api/v2/')
    ? { error: { code: 'INTERNAL', message: 'Internal server error.', retryable: false } }
    : { error: 'Internal server error' };
  return new Response(JSON.stringify(body), {
    status: 500,
    headers: { ...Object.fromEntries(res.headers), 'content-type': 'application/json' },
  });
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

// Elysia HTTP server
const app = new Elysia()
  .use(apiCors(BROWSER_ORIGINS))
  .use(healthRoutes)
  .use(runtimeRoutes)
  .use(authRoutes)
  .onBeforeHandle(authGate)
  .use(v2Routes)
  .use(commandRoutes)
  .use(agentRoutes)
  .use(moduleRoutes)
  .use(moduleAssetRoutes);

// The module commands run the /api/modules routes in-process (commands/internal.ts).
setInternalHandler((req) => app.handle(req));

/** Run a catalog command for a stream socket: the same route as POST /api/v2/commands/:name. */
async function runStreamCommand(token: string, connectionId: string, name: string, input: unknown) {
  const res = await app.handle(
    new Request(`http://internal/api/v2/commands/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-client-id': connectionId },
      body: JSON.stringify(input ?? {}),
    }),
  );
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (res.ok) return { ok: true as const, result: body };
  const parsed = apiErrorSchema.safeParse(body);
  return {
    ok: false as const,
    error: parsed.success ? parsed.data.error : { code: 'INTERNAL' as const, message: 'Internal server error.', retryable: false },
  };
}

// Helper: serve static file
function serveStatic(pathname: string): Response | null {
  const filePath = join(STATIC_DIR, pathname);
  if (!filePath.startsWith(STATIC_DIR)) return null;
  const ext = extname(filePath);
  if (ext && existsSync(filePath)) {
    // Hashed assets never change; anything else is fetched fresh so a new build is seen.
    return new Response(Bun.file(filePath), {
      headers: { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' },
    });
  }
  return null;
}

function serveIndex(): Response {
  const indexPath = join(STATIC_DIR, 'index.html');
  if (existsSync(indexPath)) {
    return new Response(Bun.file(indexPath), {
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache' },
    });
  }
  return new Response('Not Found', { status: 404 });
}

/**
 * Who a token belongs to, in the HTTP gate's order: a bare API_TOKEN (or a
 * local install's page token) is the bootstrap user; else a valid local session; else a valid SSO JWT. For the
 * stream's `auth` message.
 * `owner`: whose exchange accounts it may stream, as ownerOf says for a request; an API token has none.
 */
async function resolveSocketIdentity(token: string): Promise<(StreamIdentity & { owner: KeyOwner | null }) | null> {
  if (matchesApiToken(token) || isPageToken(token)) {
    const userId = (await getBootstrapUser()).id;
    return { userId, billingUserId: null, owner: isPageToken(token) ? { kind: 'local', userId } : null };
  }
  const session = await validateSession(token);
  if (session) return { userId: session.id, billingUserId: null, owner: { kind: 'local', userId: session.id } };
  const ssoUser = await getSsoUserFromToken(token);
  if (!ssoUser) return null;
  const billingUserId = ssoUser.authUserId ?? null;
  return { userId: ssoUser.id, billingUserId, owner: billingUserId ? { kind: 'sso', ssoUserId: billingUserId } : null };
}

// Stream v2 (/api/v2/stream): one upstream source per topic, fanned out with
// Bun's pub/sub. The Bun server exists only after Bun.serve returns.
let bunServer: Bun.Server<StreamSocketData> | null = null;
const STREAM_CANDLES_OPERATION = 'ohlcv';
const streamHub = new StreamHub({
  registry: marketRegistry,
  publish: (topic, text) => {
    bunServer?.publish(topic, text);
  },
  usage: (client, channel) => {
    // The usage meter's catalog names candles 'ohlcv'.
    const dataType = channel.type === 'candles' ? STREAM_CANDLES_OPERATION : channel.type;
    // A footprint is the trades of its instrument, added up: priced as trades.
    const operation = usageMeter.describe(streamOperationCode(channel.type === 'footprint' ? 'trades' : dataType));
    if (operation.billing_model !== 'free' && /[1-9]/.test(operation.unit_price_mm) && !client.billingUserId) {
      throw ContractError.of('FORBIDDEN', 'Central billing identity required for this paid subscription');
    }
    return usageMeter.beginStream({
      userId: client.billingUserId ?? undefined,
      operationCode: operation.operation_code,
      canonicalChannelHash: streamChannelHash(channel.exchange, channel.symbol, dataType, channel.timeframe),
      connectionId: client.id,
    });
  },
});
setFootprints(streamHub.footprints);
// Conditional orders (take profit, stop loss, trailing stop, trigger) kept and fired by this server.
const conditionalOrders = new ConditionalEngine({
  repos: repos.conditional,
  watch: (inst, onPrice) =>
    streamHub.watch({ exchange: inst.exchange, market: inst.market as Market, symbol: inst.symbol, type: 'ticker' }, (m) => {
      if (m.op === 'ticker' && typeof m.data.last === 'number') onPrice(m.data.last);
      else if (m.op === 'error' && m.fatal) console.warn(`conditional orders: no prices for ${inst.exchange} ${inst.market} ${inst.symbol}: ${m.error.message}`);
    }),
  place: async (row) => {
    const r = await tradeQueries.placeFor(
      row.ssoUserId,
      {
        account_id: row.accountId,
        exchange: row.exchange,
        market: row.market as Market,
        symbol: row.symbol,
        side: row.side as 'buy' | 'sell',
        type: row.orderType as 'market' | 'limit',
        amount: row.amount,
        ...(row.orderType === 'limit' && row.limitPrice !== null ? { price: row.limitPrice } : {}),
        ...(row.reduceOnly ? { reduce_only: true } : {}),
        // Traceable on the exchange: pm + the row id without dashes (32 characters), or a digest of it where the exchange takes another form.
        client_order_id: `pm${row.id.replace(/-/g, '').slice(0, 30)}`,
      },
      row.grantId,
    );
    return { id: r.value.id };
  },
  // Placing it hours later needs the owner's sign-in, unless it has a grant of its own: held from now until it fires or is canceled.
  hold: (row) => {
    const owner = ownerFromKey(row.ssoUserId);
    return owner.kind === 'sso' ? holdSignIn(owner.ssoUserId) : () => undefined;
  },
  notify: (row) => emitStateChanged({ userId: row.userId, domain: 'conditional_order', action: 'updated', id: row.id, data: toConditionalOrder(row) }),
  ended: (row) => void endGrant(repos.conditional, row),
  log: (message) => console.warn(message),
});
setConditionalEngine(conditionalOrders);
void conditionalOrders
  .start()
  .then((n) => n > 0 && console.log(`Conditional orders: watching ${n}`))
  .catch((error) => console.error('Conditional orders did not start:', error instanceof Error ? error.message : error));

const streamSocket = createStreamSocket({
  hub: streamHub,
  serverVersion: RELEASE_VERSION,
  allowedOrigins: BROWSER_ORIGINS,
  authenticate: resolveSocketIdentity,
  onUiResult: resolveUiCommand,
  runCommand: runStreamCommand,
});

// Use Bun.serve to wrap Elysia with static file fallback
bunServer = Bun.serve({
  // orders.propose may wait up to 120 s for the owner before it answers (Bun's default closes an idle request after 10 s).
  idleTimeout: 255,
  port: PORT,
  hostname: LISTEN_HOST,
  websocket: streamSocket.websocket,
  async fetch(req, server) {
    const pathname = new URL(req.url).pathname;

    if (LOCAL) {
      // Only this machine, by this server's own name: a rebinding page arrives with its own host name.
      if (!hostAllowed(req, PORT)) return new Response('host not allowed', { status: 403 });
      if (pathname === '/local-config') return localConfigResponse(req, { port: PORT, token: configuredApiToken() });
    }

    if (pathname === STREAM_PATH) return streamSocket.upgrade(req, server);
    // Remote MCP (Streamable HTTP): the owner's own MCP client by URL, with the API's Bearer token.
    if (pathname === '/mcp') return remoteMcp(req);

    // API routes and module bundle/asset routes go to Elysia.
    // /modules/ is outside /api/ and intentionally bypasses Bearer auth.
    // /health is a prefix: sub-routes like /health/egress-ip must reach Elysia
    // too, or they'd fall through to the SPA index fallback.
    if (pathname.startsWith('/api/') || pathname.startsWith('/health') || pathname.startsWith('/modules/')) {
      return sanitizeServerError(await app.handle(req), req);
    }

    // Try static file first
    const staticResp = serveStatic(pathname);
    if (staticResp) return staticResp;

    // SPA fallback
    return serveIndex();
  },
});

if (!ORIGINS_FROM_ENV) {
  console.warn(
    '[cors] ALLOWED_ORIGINS is unset — the API and the stream accept local dev origins only ' +
      `(${BROWSER_ORIGINS.join(', ')}). Set ALLOWED_ORIGINS to this terminal's public origin before deploying.`,
  );
}

// State changes and ui:command go to every open page of the user over the stream.
setStateEventsV2((userId, event) => {
  bunServer?.publish(userTopic(userId), JSON.stringify({ op: 'state:changed', event: toContractEvent(event) }));
});
setUiCommandsV2({
  count: (userId) => bunServer?.subscriberCount(userTopic(userId)) ?? 0,
  send: (userId, command) => {
    bunServer?.publish(
      userTopic(userId),
      JSON.stringify({ op: 'ui:command', command_id: command.id, type: command.type, payload: command.payload }),
    );
  },
});

// Register the built-in 'ccxt' provider before serving any market request
// (modules register additional providers during moduleManager.init).
registerBuiltinProviders();

// Remote contract-v1 providers (PROFITMAKER_REMOTE_PROVIDERS). Demo mode serves
// invented data only, so it never mixes in a remote source.
if (isDemoMode()) {
  if (process.env.PROFITMAKER_REMOTE_PROVIDERS) console.warn('[providers] demo mode: PROFITMAKER_REMOTE_PROVIDERS is ignored');
} else {
  setRemoteProviders(
    loadRemoteProviders({
      stream: { candles: async (req) => (await marketRegistry.call({ ...req, dataType: 'candles' }, (p) => p.candles(req))).value },
    }),
  );
}

// Modules run in this process. An error a module does not catch stops that
// module; any other one ends the server, and the supervisor starts it again.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (err: unknown) => {
    const id = moduleManager.blame(err);
    console.error(id ? `[modules] ${id} stopped after an error it did not catch:` : `[server] ${event}:`, err);
    if (id === null) process.exit(1);
  });
}

// Boot the module system. A broken module records its error and is skipped — it
// must never abort server boot.
moduleManager.init().catch((err) => {
  console.error('[modules] init failed:', err);
});

usageMeter.start();

// Resolve the public egress IP up front (cached, retried in the background on
// failure) so the first exchange IP-whitelist rejection can already name the
// address to add.
warmEgressIp();

// Cleanup cache every 10 minutes
setInterval(cleanupCache, 10 * 60 * 1000);

// Drop expired plaintext exchange credentials every minute (TTL is 60 s)
setInterval(() => sweepCredentialCache(), 60 * 1000);

// Forget finished login-throttle windows every 5 minutes
setInterval(() => sweepLoginThrottle(), 5 * 60 * 1000);

// Revoke what ended conditional orders left at the key service: now, and every hour
const sweepOrderGrants = () => void sweepGrants(repos.conditional).catch((error) => console.warn('Conditional orders: ended permissions were not read:', error instanceof Error ? error.message : error));
sweepOrderGrants();
setInterval(sweepOrderGrants, 60 * 60 * 1000);

// Cleanup expired sessions every hour
setInterval(() => void sweepExpiredSessions(), 60 * 60 * 1000);

console.log(`Profitmaker API server v${RELEASE_VERSION} running on port ${PORT} (Elysia/Bun)`);
if (isDemoMode()) console.log('Demo mode: invented market data and paper accounts only (PROFITMAKER_DEMO)');
console.log(`Stream v2: ws://localhost:${PORT}${STREAM_PATH} (mode ${RUNTIME_MODE})`);
console.log(`Database: ${databaseTarget.kind === 'postgres' ? 'Postgres' : `SQLite at ${databaseTarget.path}`}`);
console.log(`Health check: http://localhost:${PORT}/health`);
