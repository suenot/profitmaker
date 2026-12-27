# Architecture

## Workspace overview

Profitmaker is a Bun workspace monorepo: one web terminal, one server and the
packages they share. The hosted terminal runs at **terminal.marketmaker.cc**
(server **profitmaker-api.marketmaker.cc**, ecosystem sign-in at
**auth.marketmaker.cc**). A [self-hosted server](docker.md) and a
[local install](../deploy/local/README.md) run the same code.

<arch-scheme project="profitmaker">

[The scheme of the terminal, its server and what they talk to](https://www.profitmaker.cc/docs/architecture/)

</arch-scheme>

```
packages/
├── types/          @profitmaker/types          The API contract: zod schemas, the command catalog, JSON Schema
├── web/            @profitmaker/web            The terminal: SolidJS 2, Vite, Tailwind CSS
├── server/         @profitmaker/server         Elysia on Bun: commands, market data, stream, keys, modules
├── wm-core/        @profitmaker/wm-core        Window rules without a framework: snapping, bounds, resize, z-order
├── sdk/            @profitmaker/module-sdk     The SDK of third-party modules
├── mcp/            @profitmaker/mcp            MCP tools built from the command catalog
├── cli/            @profitmaker/cli            The `profitmaker` command, built from the same catalog
├── demo-exchange/  @profitmaker/demo-exchange  The invented exchange of demo mode
└── contract-tests/ @profitmaker/contract-tests Black-box tests of the API, for any server that speaks it
modules/listing/                                A module kept in this repository
templates/module-template/                      The starting point of a new module
```

### Dependency graph

```
types ──> web, server, sdk, mcp, cli, contract-tests
wm-core ─> web
sdk ────> web, server, modules/*
mcp ────> server, cli
demo-exchange ─> server
```

The page and the server share the contract and nothing else. The page imports
the types of the contract only (`import type`), so zod is not in its bundle.

## Tech stack

| Layer | Technology |
|-------|-----------|
| Runtime, package manager | Bun 1.4 |
| Terminal | SolidJS 2, TypeScript, Vite 8, Tailwind CSS 4 |
| UI parts | Kobalte, Lucide icons |
| State of the page | Solid stores saved in IndexedDB |
| Charts | Night Vision and Lightweight Charts (candles); the footprint, DOM and the rest are drawn by the terminal |
| Server | Elysia 1.4 |
| Exchanges | CCXT 4.5 (REST and CCXT Pro WebSocket) |
| Realtime | One WebSocket, `/api/v2/stream`, on the API port |
| Database | PostgreSQL or SQLite through Drizzle ORM |
| Sign-in | Accounts of the server (bcrypt), or ecosystem SSO (RS256 JWT, `jose` with a remote JWKS) |
| Exchange keys | On the server's side, in a [key source](key-sources.md); never in the browser |
| Tests | Vitest, `bun test` for SQLite, browser scenarios in headless Camoufox ([e2e](../e2e/README.md)) |

## Packages

### @profitmaker/types

The single source of truth for what the page, the server, the CLI, MCP and
other services say to each other. `@profitmaker/types/contract` holds the zod
schemas of the market data, account and state objects, the stream messages, the
error codes and the command catalog (`COMMANDS`). `bun run contracts:build`
writes them as JSON Schema to [docs/contracts/v1](contracts/v1); CI fails when
the two differ. The contract has its own version (`contract/version.ts`).

### @profitmaker/server

- **Commands** (`src/commands`): every action of the catalog, over HTTP and over
  the stream. State commands work on the database directly.
- **Market data** (`src/market`): queries, the stream hub (one upstream source per
  topic for all clients), order books with sequence numbers, footprint bars, the
  provider registry with health and failover.
- **Providers** (`src/providers`): `ccxt`, `demo` and what modules register.
- **Keys** (`src/keys`): the [key sources](key-sources.md).
- **Modules** (`src/modules`): installs [modules](modules.md) from the built-in list, a
  link or npm, loads them and proxies their calls.
- **Routes** (`src/routes`): sign-in, API v2, runtime, modules, agent, health.

The API is described in [api-v2.md](api-v2.md); sign-in, health and module
routes in [server-api.md](server-api.md).

### @profitmaker/web

The terminal. It knows one server, reads `GET /api/runtime` first, sends every
state change as a command and takes all live data from the stream. Its folders,
the live sync and the storage are described in
[packages/web/README.md](../packages/web/README.md).

### @profitmaker/module-sdk

What a module is built with: the manifest schema, the types of a module's
backend, and widgets as `mount(el, ctx)` functions of any framework, with
helpers for Solid. See [modules.md](modules.md).

## Server provider registry

The server takes market data from providers and picks one for each request:

```
providers: builtin (ccxt, or demo in demo mode), module (ctx.providers.register), remote (a contract service, Stream)
  -> which of them serve this exchange, market and data type
  -> which are healthy (three failures in a row put one at the end of the queue)
  -> lowest priority number first
  -> a failure another provider might not have: try the next one
```

A request can name its `provider`; then there is no failover. Answers say which
provider served them. `GET /api/v2/providers` lists the providers with their
capabilities and health. Orders go to one provider only and are never retried on
another. Details: [api-v2.md](api-v2.md#providers),
[data-providers.md](data-providers.md), [modules.md](modules.md#provider-modules).

## Central Accounts & SSO

Exchange keys are **not** stored in the browser. With SSO they live in the
`auth.marketmaker.cc` vault (AES-256-GCM); a server can also keep them itself or
take them from a keychain ([key sources](key-sources.md)). The page names an
`account_id`. The server fetches the keys of that account, for reading or for
trading, attaches them to the call to the exchange and never sends them back.

### Authentication

The server accepts these Bearer tokens (`middleware/requireUser.ts`):

| Token | Who it is | May trade |
|---|---|---|
| Page token | the owner at the page of a local install | yes |
| `API_TOKEN` | one user of the server, for programs (CLI, MCP, curl) | no |
| Agent token | the owner's agent on a local install, for a short time | no |
| Session | an account of this server (email and password, bcrypt, 30 days) | yes |
| SSO token | an RS256 JWT of `auth.marketmaker.cc`, checked against its public JWKS (`jose`, the algorithm pinned to RS256) | yes |

What may not trade can propose an order; the owner confirms it in the page
([api-v2.md](api-v2.md#commands)). No shared signing secret lives in this
repository. The first SSO sign-in makes a user row bound to the token's `sub`
(`users.sso_user_id`); a row with the same email is never taken over
(`ssoAuth.ts`). Accounts of the MarketMaker vault need the SSO identity, so the
other tokens do not see them.

**Several sign-ins at once.** The page holds several ecosystem sign-ins, one of
them active, in `localStorage` (`profitmaker.sso.sessions`,
`packages/web/src/session/sessions.ts`). At start it asks auth
`GET /api/v1/auth/session` with the shared `mm_session` cookie (the terminal and
auth are both `*.marketmaker.cc`), so a person signed in elsewhere in the
ecosystem is signed in here too. Adding a sign-in keeps the ones before it. A
group stores the id of an account, never its keys.

**Renewing the sign-in.** A token lives 24 hours, or 30 days when
the sign-in is remembered, and a terminal often stays open longer. From 80% of a
token's life the page asks `GET /api/v1/auth/session` for a fresh one
(`packages/web/src/session/renew.ts`):

- It looks at the clock every 10 seconds, and when the tab is shown again, the
  computer wakes or the network is back.
- One tab asks for all of them: a Web Lock around the cookie, and the last answer in
  `localStorage` (`profitmaker.sso.renewal`). The other tabs take the new token from
  the saved sessions. A sign-out takes the same lock, so a renewal still on its way
  cannot set the cookie again.
- It asks with the cookie only, so just the identity the cookie belongs to is renewed.
  The selected identity stays selected, and one that was signed out elsewhere is not
  brought back.
- The stream takes the new token on its open connection (contract 1.18.0, see
  [api-v2.md](api-v2.md)): market data keeps flowing and no command in flight is lost.
- A failed try is quiet and repeated after 1, 2, 4, 8 and then every 15 minutes. Once
  the token is over and asking did not help, the top bar shows "Sign in again" and one
  notice says what stopped working.

### From the page to the exchange

```
Page (no secrets)                   Profitmaker server            auth.marketmaker.cc
  │                                       │                              │
  ├── POST /api/v2/commands/orders.place >│  checks the token            │
  │   { account_id, symbol, side, … }     │  finds the account's source  │
  │   Authorization: Bearer <SSO token>   ├── keys of account_id ───────>│  checks the grant,
  │                                       │   to trade                   │  decrypts the keys
  │                                       │<── keys, or a refusal ───────│  (403 when read only)
  │                                       │  signs the exchange request  │
  │<── the order, or an error code ───────│  (keys stay on the server)   │
```

- **Two ways to the auth service** (`services/authAccounts.ts`). Keys come over an
  internal call with a server secret (`X-Internal-Secret`), or from a separate key
  service when `EXCHANGE_KEYS_URL` is set; the call carries the user's token as
  proof, or the id of the standing grant of a conditional order that may fire while
  its owner is signed out ([conditional-orders.md](conditional-orders.md#sign-in)).
  The keys stay in memory for at most 60 seconds and are never saved or logged.
  Adding, sharing and removing accounts goes to the auth service with the user's own
  token, so the page talks to one server only.
- **Access.** An order asks for the keys to trade. An account or share that is read
  only is refused by the auth service, and the server checks the answer again.

## Data flow

### Market data

```
A widget opens
  -> data.market({ exchange, market, symbol, type, timeframe }) returns a handle
  -> the page subscribes to the topic on /api/v2/stream (once, however many widgets show it)
  -> the server starts one upstream source for the topic, or joins the running one
  -> first a snapshot, then deltas; a gap in the sequence asks for a new snapshot
  -> the page changes its copy in place and redraws at most once per frame
The last widget closes -> the page unsubscribes -> the last page leaves -> the server stops the source
```

History (candles, past trades) comes over `GET /api/v2/market/*`. When the stream
stays down, the page polls the same routes and says so. When it is back, the page
reads the trades and candles it missed; trades that the exchange's history no longer
holds stay missing, and the tape marks the place. Market data is not saved in the
browser.

### State

```
A person moves a widget, or an agent runs widgets.move
  -> the page changes its store at once and saves it in IndexedDB
  -> the command goes to the server, which writes the database
  -> state:changed goes to every other open page of the user
```

The server is the source of truth for a signed-in user. Without a sign-in the
workspace lives in the browser only. See [state-management.md](state-management.md).

### Account data

Orders and positions are read again every 2 seconds while a widget shows them,
own trades every 10 seconds, balances at the interval in the settings, and all of
them at once after an own order.

## Widget system

A widget window (`packages/web/src/windows/WidgetFrame.tsx`) drags, resizes,
collapses, maximizes, renames and closes a widget and shows its group. The rules
behind it (8 px snapping, the 250 x 150 minimum size, bounds, z-order, collapse
slots) are plain functions in `packages/wm-core`, covered by table tests and a
fuzz test.

The body comes from the catalog (`packages/web/src/widgets/catalog.ts` and
`registry.ts`), where each widget loads on first use, or from an installed module
(`moduleRegistry.ts`). A type the terminal does not know shows "unknown widget"
and keeps its place and settings.

See [widgets.md](widgets.md) for the list and for adding a widget.

## Module system

Modules are npm packages (keyword `profitmaker-module`) that add widgets to the
page, services to the server, or both.

- **Server** (`packages/server/src/modules`). The module manager installs, enables
  and disables modules, checks their manifests, mounts each backend under
  `/api/modules/<id>` and serves the frontend bundle from `/modules/<id>/bundle.js`.
  A backend gets a context with a log, storage, jobs, providers and ccxt.
- **Where a module comes from.** Three sources, one install path: the list built into
  the terminal (`catalog.ts`: name, version, archive link, SHA-256), the https link of a
  module archive, and npm. `archive.ts` downloads an archive, checks its hash when the
  list gives one, and reads the package name and version from it. The manager keeps the
  file under `archives/` in the modules folder, so a reinstall needs no network. The
  search joins the list and npm; without npm it still answers with the list.
- **Page** (`packages/web/src/modules/host.ts`). It reads the installed list, checks
  `minTerminalApi`, adds the styles, imports each bundle and registers its widgets.
  A widget is `mount(el, ctx)`: the module brings its own framework and shares
  nothing with the terminal's.

See [modules.md](modules.md) for the contract and
`templates/module-template/` for a working example.

## Storage in the browser

| Where | What |
|---|---|
| IndexedDB `profitmaker` | the workspace, groups, deals, hotkeys, notifications, preferences and a copy of the user's settings, one document each |
| IndexedDB `profitmaker-portfolio-v2` | hourly snapshots of the portfolio total, 90 days |
| `localStorage` | sign-ins, the API token of a server without sign-in, the look for the first paint |

The documents are listed in [state-management.md](state-management.md). Exchange
keys are never there. What the server keeps is in [storage.md](storage.md).
