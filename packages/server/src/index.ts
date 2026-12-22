import { Elysia } from 'elysia';
import { Server as SocketIOServer } from 'socket.io';
import { existsSync } from 'fs';
import { join, extname } from 'path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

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
import { dashboardRoutes } from './routes/dashboards';
import { widgetRoutes } from './routes/widgets';
import { groupRoutes } from './routes/groups';
import { accountRoutes } from './routes/accounts';
import { settingsRoutes } from './routes/settings';
import { providerRoutes } from './routes/providers';
import { exchangeRoutes } from './routes/exchange';
import { proxyRoutes } from './routes/proxy';
import { moduleRoutes, moduleAssetRoutes } from './routes/modules';
import { uiRoutes } from './routes/ui';
import { moduleManager } from './modules/manager';
import { authGate } from './middleware/authGate';
import { apiCors, browserOrigins } from './middleware/cors';
import { isDemoMode, registerBuiltinProviders } from './providers';
import { RELEASE_VERSION } from './version';
import { cleanupCache } from './services/ccxtCache';
import { holdSignIn, sweepCredentialCache } from './services/authAccounts';
import { heldSignIns } from './services/heldSignIns';
import { startKeySources } from './keys/registry';
import { ownerFromKey, ownerKey, type KeyOwner } from './keys/types';
import { sweepLoginThrottle } from './services/loginThrottle';
import { warmEgressIp } from './services/egressIp';
import { validateSession, sweepExpiredSessions } from './services/auth';
import { matchesApiToken } from './services/apiToken';
import { getBootstrapUser } from './services/bootstrapUser';
import { getSsoUserFromToken } from './services/ssoAuth';
import { setStateEventsIO, setStateEventsV2, userRoom } from './services/stateEvents';
import { setUiCommandsIO, setUiCommandsV2, registerUiCommandSocket, resolveUiCommand } from './services/uiCommands';
import { databaseTarget } from './db';
import {
  createSubscriptionKey,
  startWebSocketSubscription,
  addSubscription,
  hasSubscription,
  removeSubscriptionFromSocket,
  removeSocketSubscriptions,
  type WebSocketSubscription,
} from './services/wsSubscriptions';
import { usageMeter } from './services/usageMeter';
import { userSecretsKey } from './services/userSecretsConfig';
import {
  activatePrivateSubscription,
  hasPrivateSubscription,
  startPrivateSubscription,
  stopPrivateSubscription,
  stopSocketPrivateSubscriptions,
} from './services/privateWsSubscriptions';

const PORT = Number(process.env.PORT) || 3001;
// local | cloud | selfhost (GET /api/runtime). Read now so a typo stops the start.
const RUNTIME_MODE = readRuntimeMode();
// The address the API and Socket.IO listen on. Unset: every interface, as
// before (Docker publishes the ports). 127.0.0.1 keeps the server off the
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

// Browser origins allowed to reach the REST API and the Socket.IO server (which
// always runs cross-origin from the SPA — it listens on PORT + 1). Unset ⇒ local
// dev origins only; a deployed terminal MUST set ALLOWED_ORIGINS to the public
// origin(s) its client is served from.
const { origins: BROWSER_ORIGINS, fromEnv: ORIGINS_FROM_ENV } = browserOrigins(process.env.ALLOWED_ORIGINS, PORT);

// Subscriptions are backed by a live exchange websocket each, so an unbounded
// count is a resource-exhaustion lever. Applies per socket.
const MAX_SUBSCRIPTIONS_PER_SOCKET = 50;
const PUBLIC_MARKET_DATA_TYPES = new Set(['ticker', 'trades', 'orderbook', 'ohlcv']);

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
  .use(dashboardRoutes)
  .use(widgetRoutes)
  .use(groupRoutes)
  .use(accountRoutes)
  .use(settingsRoutes)
  .use(providerRoutes)
  .use(exchangeRoutes)
  .use(v2Routes)
  .use(commandRoutes)
  .use(agentRoutes)
  .use(proxyRoutes)
  .use(uiRoutes)
  .use(moduleRoutes)
  .use(moduleAssetRoutes);

// Commands run the v1 state routes in-process (commands/internal.ts).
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
 * local install's page token) is the bootstrap user; else a valid local session; else a valid SSO JWT. Shared by
 * the Socket.IO `authenticate` event and the v2 stream's `auth` message.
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
    // Same pricing operations as the Socket.IO stream (candles are 'ohlcv' there).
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
    const r = await tradeQueries.placeFor(row.ssoUserId, {
      account_id: row.accountId,
      exchange: row.exchange,
      market: row.market as Market,
      symbol: row.symbol,
      side: row.side as 'buy' | 'sell',
      type: row.orderType as 'market' | 'limit',
      amount: row.amount,
      ...(row.orderType === 'limit' && row.limitPrice !== null ? { price: row.limitPrice } : {}),
      ...(row.reduceOnly ? { reduce_only: true } : {}),
      // Traceable on the exchange: pm + the row id without dashes (32 characters).
      client_order_id: `pm${row.id.replace(/-/g, '').slice(0, 30)}`,
    });
    return { id: r.value.id };
  },
  // Placing it hours later needs the owner's sign-in: held from now until it fires or is canceled.
  hold: (row) => {
    const owner = ownerFromKey(row.ssoUserId);
    return owner.kind === 'sso' ? holdSignIn(owner.ssoUserId) : () => undefined;
  },
  notify: (row) => emitStateChanged({ userId: row.userId, domain: 'conditional_order', action: 'updated', id: row.id, data: toConditionalOrder(row) }),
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

// Socket.IO runs its own HTTP server on PORT + 1, on the same address as the
// API. Any other request gets 404, as with new SocketIOServer(port).
const ioHttp = createServer((_req, res) => {
  res.writeHead(404);
  res.end();
});
const io = new SocketIOServer(ioHttp, {
  cors: { origin: BROWSER_ORIGINS, methods: ['GET', 'POST'] },
});
ioHttp.listen(PORT + 1, LISTEN_HOST);

if (!ORIGINS_FROM_ENV) {
  console.warn(
    '[cors] ALLOWED_ORIGINS is unset — the API and Socket.IO accept local dev origins only ' +
      `(${BROWSER_ORIGINS.join(', ')}). Set ALLOWED_ORIGINS to this terminal's public origin before deploying.`,
  );
}

// Wire the Socket.IO server into the state-change and ui:command services so
// REST mutations can broadcast to a user's room and commands can round-trip.
setStateEventsIO(io);
setUiCommandsIO(io);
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

// Register the built-in 'ccxt' provider before serving any /api/exchange request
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

// Boot the module system once Socket.IO is available. A broken module records
// its error and is skipped — it must never abort server boot.
moduleManager.init(io).catch((err) => {
  console.error('[modules] init failed:', err);
});

usageMeter.start();

// Resolve the public egress IP up front (cached, retried in the background on
// failure) so the first exchange IP-whitelist rejection can already name the
// address to add.
warmEgressIp();

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);

  // Subscription ids this socket actually created. Tracked here because the
  // shared registry keys teardown by subscription id alone, so without an
  // ownership set any socket could unsubscribe another socket's stream.
  const ownedSubscriptions = new Set<string>();
  const ownedPrivateSubscriptions = new Set<string>();
  const pendingPrivateSubscriptions = new Set<string>();
  // The private streams of this socket reconnect on its user's sign-in, held while it is open.
  let releaseSignIn: (() => void) | null = null;

  // Acks for ui:command round-trips (POST /api/ui/command).
  registerUiCommandSocket(socket);

  socket.on('authenticate', async (data) => {
    // Resolve the caller to a user (same order as the HTTP gate): a bare
    // API_TOKEN maps to the bootstrap user; else a valid local session; else a
    // valid SSO JWT from auth.marketmaker.cc. On success the socket joins that
    // user's room so it receives state:changed / ui:command events.
    let userId: string | null = null;
    let billingUserId: string | null = null;
    let keyOwner: KeyOwner | null = null;
    try {
      if (typeof data?.token === 'string') {
        const identity = await resolveSocketIdentity(data.token);
        userId = identity?.userId ?? null;
        billingUserId = identity?.billingUserId ?? null;
        keyOwner = identity?.owner ?? null;
      }
    } catch (err) {
      console.error('[socket] authenticate failed:', err);
    }

    if (!userId) {
      socket.emit('auth_error', { error: 'Invalid token' });
      socket.disconnect();
      return;
    }

    releaseSignIn?.();
    releaseSignIn = null;
    if (billingUserId && socket.connected) {
      releaseSignIn = holdSignIn(billingUserId);
      heldSignIns.offer(billingUserId, data.token);
    }
    socket.data.userId = userId;
    socket.data.billingUserId = billingUserId;
    socket.data.keyOwner = keyOwner;
    socket.join(userRoom(userId));
    socket.emit('authenticated', { success: true, userId });
  });

  socket.on('subscribe', async (data) => {
    const { exchangeId, symbol, dataType, timeframe, config, providerId } = data;
    // Name the stream in every refusal: a client with several subscribes in
    // flight on one socket must know which one failed.
    const refuse = (error: string) =>
      socket.emit('subscription_error', { error, exchangeId, symbol, dataType, timeframe });
    if (!exchangeId || !symbol || !dataType) {
      refuse('Missing required parameters');
      return;
    }
    // Public market data remains usable without an account. Anything capable
    // of exposing account state must use an authenticated socket (and new
    // clients use the credential-free private:* accountId protocol instead).
    if (!socket.data.userId && !PUBLIC_MARKET_DATA_TYPES.has(dataType)) {
      refuse('Authentication required for account data');
      return;
    }

    if (ownedSubscriptions.size >= MAX_SUBSCRIPTIONS_PER_SOCKET) {
      refuse(`Subscription limit reached (max ${MAX_SUBSCRIPTIONS_PER_SOCKET} per connection)`);
      return;
    }

    const subscriptionKey = createSubscriptionKey(exchangeId, symbol, dataType, timeframe);
    const subscriptionId = `${socket.id}:${subscriptionKey}`;
    const operationCode = streamOperationCode(dataType);
    const operation = usageMeter.describe(operationCode);

    // A paid operation without a canonical auth-service identity could never be
    // settled safely. Unknown and explicitly-free operations remain available.
    if (operation.billing_model !== 'free' && /[1-9]/.test(operation.unit_price_mm) && !socket.data.billingUserId) {
      refuse('Central billing identity required for this paid subscription');
      return;
    }

    if (hasSubscription(subscriptionId)) {
      refuse('Subscription already exists');
      return;
    }

    const usage = usageMeter.beginStream({
      userId: socket.data.billingUserId ?? undefined,
      operationCode,
      canonicalChannelHash: streamChannelHash(exchangeId, symbol, dataType, timeframe),
      connectionId: socket.id,
    });
    // Provider resolution and the initial watch call are setup time. Active
    // billing begins only after the first successfully delivered publication.
    usage.pause();

    const subscription: WebSocketSubscription = {
      id: subscriptionId,
      socketId: socket.id,
      exchangeId,
      symbol,
      dataType,
      timeframe,
      config: { ...config, ccxtType: 'pro' as const },
      providerId,
      isActive: true,
      usage,
    };

    addSubscription(subscription);
    ownedSubscriptions.add(subscriptionId);

    try {
      await startWebSocketSubscription(
        subscription,
        (sid, d) => io.to(sid).emit('data', d),
        (sid, d) => io.to(sid).emit('error', d)
      );
      socket.emit('subscribed', {
        subscriptionId,
        exchangeId,
        symbol,
        dataType,
        timeframe,
        operationCode: operation.operation_code,
        billingModel: operation.billing_model,
        priceVersion: operation.price_version ?? 'unregistered',
        unitPriceMm: operation.unit_price_mm,
        unitType: operation.unit_type,
        channelWeight: operation.channel_weight ?? '1',
      });
    } catch (error) {
      // Clean up orphan subscription on failure
      ownedSubscriptions.delete(subscriptionId);
      removeSubscriptionFromSocket(socket.id, subscriptionId);
      refuse(error instanceof Error ? error.message : 'Unknown error');
    }
  });

  socket.on('private:subscribe', async (data) => {
    // Demo mode has paper accounts only; private streams would need a real exchange.
    if (isDemoMode()) {
      socket.emit('private:error', { error: 'Private streams are not available in demo mode', fatal: true });
      return;
    }
    // Keys are resolved here for the owner of the account. The browser sends
    // account/routing ids only; inline credentials are never accepted on this event.
    const keyOwner = socket.data.keyOwner as KeyOwner | null | undefined;
    if (!keyOwner) {
      socket.emit('private:error', { error: 'Private streams need your own sign-in: an access token uses no exchange accounts', fatal: true });
      return;
    }

    const accountId = typeof data?.accountId === 'string' ? data.accountId.trim() : '';
    const exchangeId = typeof data?.exchangeId === 'string' ? data.exchangeId.trim() : '';
    const symbol = typeof data?.symbol === 'string' ? data.symbol.trim() : '';
    const market = typeof data?.market === 'string' ? data.market.trim() : undefined;
    if (!accountId || !exchangeId || !symbol) {
      socket.emit('private:error', { error: 'accountId, exchangeId and symbol are required', fatal: true });
      return;
    }
    if (
      ownedSubscriptions.size
      + ownedPrivateSubscriptions.size
      + pendingPrivateSubscriptions.size
      >= MAX_SUBSCRIPTIONS_PER_SOCKET
    ) {
      socket.emit('private:error', { error: `Subscription limit reached (max ${MAX_SUBSCRIPTIONS_PER_SOCKET})`, fatal: true });
      return;
    }

    const privateKey = createHash('sha256')
      .update(`${ownerKey(keyOwner)}:${accountId}:${exchangeId}:${market ?? 'spot'}:${symbol}`)
      .digest('hex');
    const subscriptionId = `${socket.id}:private:${privateKey}`;
    if (hasPrivateSubscription(subscriptionId) || pendingPrivateSubscriptions.has(subscriptionId)) {
      socket.emit('private:error', { subscriptionId, accountId, error: 'Private subscription already exists', fatal: true });
      return;
    }

    pendingPrivateSubscriptions.add(subscriptionId);
    try {
      const subscription = await startPrivateSubscription({
        id: subscriptionId,
        socketId: socket.id,
        owner: keyOwner,
        accountId,
        exchangeId,
        symbol,
        market,
        emitData: (socketId, event) => io.to(socketId).emit('private:data', event),
        emitError: (socketId, event) => io.to(socketId).emit('private:error', event),
        emitHeartbeat: (socketId, event) => io.to(socketId).emit('private:heartbeat', event),
      });
      if (!socket.connected) {
        await stopPrivateSubscription(subscriptionId);
        return;
      }
      ownedPrivateSubscriptions.add(subscriptionId);
      socket.emit('private:subscribed', {
        subscriptionId,
        accountId,
        exchangeId,
        symbol,
        capabilities: subscription.capabilities,
        generation: subscription.runtimeGeneration,
      });
      activatePrivateSubscription(subscriptionId);
    } catch {
      socket.emit('private:error', {
        accountId,
        error: 'Private subscription failed',
        fatal: true,
      });
    } finally {
      pendingPrivateSubscriptions.delete(subscriptionId);
    }
  });

  socket.on('private:unsubscribe', (data) => {
    const subscriptionId = typeof data?.subscriptionId === 'string' ? data.subscriptionId : '';
    if (!subscriptionId || !ownedPrivateSubscriptions.has(subscriptionId)) {
      socket.emit('private:error', { error: 'Unknown private subscription', fatal: true });
      return;
    }
    ownedPrivateSubscriptions.delete(subscriptionId);
    void stopPrivateSubscription(subscriptionId);
    socket.emit('private:unsubscribed', { subscriptionId });
  });

  socket.on('unsubscribe', (data) => {
    const { subscriptionId } = data;
    if (!subscriptionId) {
      socket.emit('unsubscribe_error', { error: 'Missing subscriptionId' });
      return;
    }
    // Teardown is keyed by subscription id alone, so refuse ids this socket does
    // not own — otherwise passing `${otherSocketId}:${key}` kills their stream.
    if (!ownedSubscriptions.has(subscriptionId)) {
      socket.emit('unsubscribe_error', { error: 'Unknown subscription' });
      return;
    }
    ownedSubscriptions.delete(subscriptionId);
    removeSubscriptionFromSocket(socket.id, subscriptionId);
    socket.emit('unsubscribed', { subscriptionId });
  });

  socket.on('disconnect', () => {
    ownedSubscriptions.clear();
    ownedPrivateSubscriptions.clear();
    pendingPrivateSubscriptions.clear();
    removeSocketSubscriptions(socket.id);
    void stopSocketPrivateSubscriptions(socket.id);
    releaseSignIn?.();
    releaseSignIn = null;
  });
});

// Cleanup cache every 10 minutes
setInterval(cleanupCache, 10 * 60 * 1000);

// Drop expired plaintext exchange credentials every minute (TTL is 60 s)
setInterval(() => sweepCredentialCache(), 60 * 1000);

// Forget finished login-throttle windows every 5 minutes
setInterval(() => sweepLoginThrottle(), 5 * 60 * 1000);

// Cleanup expired sessions every hour
setInterval(() => void sweepExpiredSessions(), 60 * 60 * 1000);

console.log(`Profitmaker API server v${RELEASE_VERSION} running on port ${PORT} (Elysia/Bun)`);
if (isDemoMode()) console.log('Demo mode: invented market data and paper accounts only (PROFITMAKER_DEMO)');
console.log(`WebSocket server running on port ${PORT + 1} (Socket.IO)`);
console.log(`Stream v2: ws://localhost:${PORT}${STREAM_PATH} (mode ${RUNTIME_MODE})`);
console.log(`Database: ${databaseTarget.kind === 'postgres' ? 'Postgres' : `SQLite at ${databaseTarget.path}`}`);
console.log(`Health check: http://localhost:${PORT}/health`);
