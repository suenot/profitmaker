# Modules

Profitmaker is extensible through **modules** — packages that add widgets
(frontend) and/or services (backend) to a running terminal. A module is
described by a manifest embedded in its `package.json`. The host installs it
from an archive or from npm ([three ways](#where-a-module-comes-from)),
validates its manifest, mounts their backend routes under
`/api/modules/<id>`, and serves their frontend bundle from `/modules/<id>`.

> Starting point: copy `templates/module-template/` — it ships a working backend
> half and a widget, with build scripts and a vite config. See its `README.md`
> and `AGENTS.md` for the full build/dev/publish loop.

- The host extension API version is **`TERMINAL_API_VERSION`** (currently
  `2.0.0`), exported from `@profitmaker/module-sdk`. Modules declare a compatible
  range via `profitmaker.minTerminalApi`. Modules built with SDK 1, for the React
  client of versions before 4.0, need [a new build](#moving-a-module-from-sdk-1).

## Discovery & packaging

A module is a normal npm package. Two things make it a module:

- a **`profitmaker`** key in `package.json` — the manifest, and
- the **`profitmaker-module`** keyword, by which the Module Store finds it on npm
  (`keywords:profitmaker-module`).

### Where a module comes from

The registry is one of three ways, and the terminal works without it:

| Way | Install with | What the server does |
|-----|--------------|----------------------|
| **The terminal's own list** | `{ name }` | Downloads the archive the list points at (a GitHub Release of this repo) and checks its SHA-256. The list is `packages/server/src/modules/catalog.ts`. |
| **A link** | `{ url }` | Downloads the archive from any https address. |
| **npm** | `{ name, version? }` | `bun add --exact`. |

A name in the terminal's own list comes from the list, unless `version` asks for
another version: then it comes from npm.

An archive is what `bun pm pack` (or `npm pack`) makes: a `.tgz` with
`package/package.json` inside. Rules for a link:

- https only, on every redirect too; up to 50 MB and 60 seconds;
- `version` in `package.json` is one exact version;
- the manifest, the terminal API range and the owner of the module id are checked
  before anything on the disk changes;
- the server keeps the file in `<modules dir>/archives/` until the module is
  replaced or removed. The link is kept without its query, because a query may
  carry a key, and shown as `sourceUrl`;
- packages in `dependencies` still come from npm, so bundle them. The template does.

Recommended package name: `profitmaker-module-<id>` or
`@scope/profitmaker-module-<id>`.

## Manifest reference

The `profitmaker` key is validated against `ModuleManifestSchema`
(`@profitmaker/module-sdk`) by the server, on install and when a dev module
is loaded. The client receives the validated manifest from the server's module
list and only checks `minTerminalApi` before loading a bundle. A module must
declare at least one of `frontend` or `backend`.

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `manifestVersion` | `1` | yes | — | Literal `1`. |
| `id` | string | yes | — | Lowercase kebab-case, must start with a letter (`^[a-z][a-z0-9-]*$`). Used in URLs and widget-type namespacing. |
| `displayName` | string | yes | — | Human-readable name. |
| `description` | string | no | `''` | Shown in the Module Store. |
| `minTerminalApi` | string | no | `'>=1.0.0'` | Semver range checked against `TERMINAL_API_VERSION`. Set `'>=2.0.0'`: the default means terminal API 1, and this terminal refuses it. |
| `permissions` | string[] | no | `[]` | Declarative (see below). |
| `frontend` | object | no\* | — | Frontend bundle descriptor. |
| `backend` | object | no\* | — | Backend entry descriptor. |

\* At least one of `frontend` / `backend` is required.

### `frontend`

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `entry` | string | yes | — | Path inside the package to the ESM bundle, e.g. `dist/frontend/index.js`. Served at `/modules/<id>/bundle.js`. |
| `style` | string | no | — | Optional stylesheet, served at `/modules/<id>/style.css`. |
| `widgets` | object[] | no | `[]` | Display metadata for the store; the widgets the bundle exports are authoritative. |

Each `widgets[]` entry: `type` (`<moduleId>.<widgetName>`), `title`,
`description?`, `category` (default `modules`).

### `backend`

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `entry` | string | yes | — | Path to the backend ESM entry, e.g. `dist/backend/index.js`. Default-exports a `BackendModule`. |
| `routes` | string[] | no | `[]` | Informational list of mounted route suffixes. |
| `services` | string[] | no | `[]` | Informational list of long-running services. |

### `permissions`

Shown in the Module Store so users see what a module touches, and enforced by
the server on the backend context: a call to a `ctx` API whose permission the
manifest does not declare throws `ModulePermissionError` (an async API
rejects with it). Allowed values:

| Permission | Meaning | Enforced on |
|------------|---------|-------------|
| `market-data` | reads public market data (candles/trades/orderbook/ticker) | `ctx.ccxt.getInstance()` without credentials |
| `private-data` | reads private account data (balances/orders/positions) | `ctx.ccxt.getInstance()` with `apiKey`/`secret`/`password` (this or `orders`) |
| `orders` | places or cancels orders | `ctx.ccxt.getInstance()` with credentials (this or `private-data`) |
| `network` | makes its own outbound network requests (backend) | declared only |
| `storage` | persists its own state via `ctx.storage` | `ctx.storage.*` |
| `jobs` | runs background jobs via `ctx.jobs` | `ctx.jobs.*` |
| `provider` | registers a server-side data/trading provider via `ctx.providers` | `ctx.providers.register()` |

This is a contract check, not a sandbox: backend code runs inside the server
process and could import libraries or open sockets on its own. Install only
modules you trust.

### Example

```jsonc
{
  "name": "profitmaker-module-example",
  "version": "0.1.0",
  "keywords": ["profitmaker-module"],
  "profitmaker": {
    "manifestVersion": 1,
    "id": "example",
    "displayName": "Example Module",
    "minTerminalApi": ">=2.0.0",
    "permissions": ["market-data", "storage", "jobs"],
    "frontend": {
      "entry": "dist/frontend/index.js",
      "style": "dist/frontend/style.css",
      "widgets": [{ "type": "example.hello", "title": "Example Hello" }]
    },
    "backend": { "entry": "dist/backend/index.js", "routes": ["/hello"] }
  }
}
```

## Backend modules

The backend entry default-exports a `BackendModule`:

```ts
import { Elysia } from 'elysia';
import type { BackendModule } from '@profitmaker/module-sdk';

const mod: BackendModule = {
  async start(ctx) {
    const routes = new Elysia().get('/hello', () => ({ ok: true }));
    return { routes };
  },
  async stop() { /* optional cleanup */ },
};
export default mod;
```

`start(ctx)` may return `{ routes }` (an Elysia plugin) or nothing. `stop()` is
optional; the host force-clears jobs on stop regardless.

### Routes are relative to root

The Elysia plugin you return defines routes **relative to root**:

```ts
new Elysia().get('/hello', ...)   // NOT '/api/modules/example/hello'
```

The host mounts the plugin under `/api/modules/<id>` and **strips that prefix**
before dispatching. A request to `/api/modules/example/hello` arrives at your
plugin as `/hello`. The dispatch route is a catch-all registered after the
built-in module-management routes, so paths like `/install`, `/enable` etc.
can never be shadowed by a module.

A widget calls it with `ctx.fetch('/hello')`: the host adds the prefix and the
user's sign-in.

### `BackendModuleContext`

`start(ctx)` receives this context (`@profitmaker/module-sdk`):

| Member | Type | Description |
|--------|------|-------------|
| `id` | `string` | The module's manifest id. |
| `version` | `string` | Installed package version. |
| `log` | `{ info, warn, error }` | Console logger prefixed with `[module:<id>]`. |
| `routesPrefix` | `string` | `'/api/modules/<id>'` — the mount prefix (informational; your routes are still root-relative). |
| `ccxt.getInstance(cfg)` | `Promise<exchange>` | Shared server-side CCXT access — same instance cache and rate-limit budgets as the terminal. `cfg`: `{ exchangeId, marketType?, sandbox?, apiKey?, secret?, password? }`. |
| `providers.register(factory)` | `Disposable` | Register a server-side data/trading provider (see **Provider modules** below). Auto-unregistered on stop/disable. Throws `NotSupported` on a demo server. |
| `providers.unregister(id)` | `boolean` | Remove a provider this module registered. |
| `storage` | `ModuleStorage` | Per-module persisted JSON: `get<T>(key)`, `set(key, value)`, `delete(key)`, `all()`. Backed by one file under the server's modules dir, written atomically (temp+rename) and debounced. Survives enable/disable; treat as small key/value state. |
| `jobs` | `ModuleJobs` | `every(ms, fn, name?)` and `once(ms, fn)` return a `Disposable`. **All jobs are force-cleared when the module stops or is disabled**, so a forgotten interval can't outlive the module. |
| `env.dataDir` | `string` | Absolute path to the module-state directory. |

#### Example using the full surface

```ts
const mod: BackendModule = {
  async start(ctx) {
    let n = (await ctx.storage.get<number>('count')) ?? 0;
    ctx.jobs.every(10_000, async () => {
      n += 1;
      await ctx.storage.set('count', n);
      ctx.log.info('tick', n);
    });
    const routes = new Elysia()
      .get('/count', () => ({ n }))
      .get('/ticker', async ({ query }) => {
        const ex = await ctx.ccxt.getInstance({ exchangeId: String(query.exchange) });
        return ex.fetchTicker(String(query.symbol));
      });
    return { routes };
  },
};
export default mod;
```

## Provider modules

A **provider module** registers a server-side data/trading provider, so the
terminal can serve market data from something other than the built-in `ccxt` —
for example a different exchange SDK, an aggregator, or a **native binding** (a
Rust implementation compiled to a Node.js napi addon, installed via
`bun add your-native-pkg`). Nothing in the contract assumes pure JS.

### Registration

In `start(ctx)`, call `ctx.providers.register(factory)` with a
`ServerProviderFactory` (from `@profitmaker/module-sdk`). On a demo server
([Demo provider](data-providers.md#demo-provider)) the call throws
`NotSupported`, and a module that does not catch it fails to start:

```ts
import type { ServerProviderFactory } from '@profitmaker/module-sdk';

const factory: ServerProviderFactory = {
  id: 'mock',                       // stable id used for explicit selection + listing
  displayName: 'Mock Provider',
  supportedExchanges: ['mockex'],   // every exchange by its id; '*' is refused
  priority: 150,                    // lower wins; 101 is the lowest for a module
  create: (config) => makeInstance(config), // -> ServerProviderInstance
};

const mod: BackendModule = {
  async start(ctx) {
    ctx.providers.register(factory); // auto-unregistered on stop/disable
  },
};
```

The server refuses a registration, and the module fails to start, when it names
`'*'` as its exchanges, when its priority is not a whole number from 101 to
4294967295, or when its `id` belongs to the server (`ccxt`, `ccxt-accounts`,
`demo`, `tradersdk`). So an installed module cannot put itself in front of the
providers of the server and receive the keys of every account. A module that
declares trading for an exchange does get the keys of the accounts on that
exchange: install only modules that you trust with them.

`create(config)` returns a `ServerProviderInstance` implementing
`fetchTicker/OrderBook/Trades/OHLCV/Balance`, `getCapabilities`, `getMarket`,
`watch(dataType, symbol, timeframe?)`, and an optional `trading` block (omit it
for a read-only provider). Methods return payloads as ccxt shapes them; the
server turns them into [contract v1](contracts/README.md).

### Routing & priority

The market and account routes, the commands and the live stream pick the provider
of a request the same way:

- **Pinned:** `provider` in the query, the command input or the topic names one
  provider, and there is no failover then.
- **By priority:** otherwise the provider with the lowest `priority` whose
  `supportedExchanges` covers the exchange wins, and the next one stands in while
  it fails. The built-in `ccxt` has priority `100` and comes first for the
  exchanges it knows. An exchange that only a module names goes to that module.
- **Orders have no stand-in:** placing, canceling and transfers go to the first
  provider only, so nothing is sent twice.

Every answer names its provider in the `X-Profitmaker-Provider` header.
`GET /api/v2/providers` lists all registered providers with their capabilities
and health.

### Lifecycle

All providers a module registers are **auto-unregistered when the module stops
or is disabled** — no manual cleanup needed. Live subscriptions that were served
by the provider stop with it: the topic moves to another provider that serves the
exchange, or ends with `NO_PROVIDER` when none does. Enabling the module again
lets new subscriptions use its provider once more.

A full working example lives in [`examples/provider-module`](../examples/provider-module).

## Runtime model

Modules are loaded once at server boot (and on install). Bun has **no reliable
ESM cache eviction**, so operations that change code on disk cannot hot-swap an
already-imported module — they set `pendingRestart` and take full effect on the
next server restart. Operations that only change *state* apply immediately.

| Operation | Code re-imported? | Routes/jobs | Restart needed? |
|-----------|-------------------|-------------|-----------------|
| `install` | yes (fresh import) | started immediately | no |
| `enable` | reuses loaded code | started immediately | no |
| `disable` | — | stopped + jobs cleared immediately | no |
| `upgrade` | only if the old code never ran | unchanged until restart | **yes** (`pendingRestart`), unless the old code never ran |
| `uninstall` | no (stays resident) | stopped + removed immediately | **yes** (`pendingRestart`) |

A module that throws during load or `start()` is recorded with an `error` and
left **installed but inactive** — a broken module never aborts server boot. The
next boot tries it again.

The terminal API is checked on install and on every start, so a module that was
installed before an update of the terminal is checked too. A module whose range
also admits terminal API 1, such as the default `>=1.0.0`, was built for API 1
and does not start: publish a version that asks for `>=2.0.0`, then press
Upgrade in the Module Store.

An error a module does not catch later (in a timer, a stream callback, a promise
without `catch`) stops that module and is shown as its `error`; the server and
the other modules go on. This works when the error's stack leads into the
module's folder. A module still runs in the server's process and can end it, for
example with `process.exit()`: install only modules you trust.

### In the Rust server

The [Rust server](../server-rs/README.md) runs the same module manager in a
separate Bun process:

- **It runs on demand.** The first request to a module starts it. It stops
  after `PROFITMAKER_HOST_IDLE_SECONDS` (120 by default) without a request, an
  open answer or a running job, so a module with a job keeps it running. The
  list and the files for the page come from the disk and start nothing.
- **A module ends its own process, not the server.** The requests in flight
  fail with `502`, and the next request starts the process again.
- **New code runs at once.** After an upgrade or a removal only this process
  restarts, so nothing waits for a restart of the server.
- **The server keeps its own secrets.** The API token, the master key of the
  accounts, the database address and other credentials of the server are not in
  the environment of the modules. Every other variable is, such as the API key
  of the module's own service. A module that needs a withheld one gets it by
  name: `PROFITMAKER_MODULES_ENV=AUTH_INTERNAL_SECRET`.

This is no sandbox. The process runs as the same user as the server and can read
the same files, so the rule stays: install only modules you trust.

**Provider modules** work there too. The server asks the process once, at its
start and after every change, which providers the modules registered, and
remembers the answer. So the lists of providers and exchanges start nothing. A
request for an exchange of a module starts the process, and an open subscription
keeps it running. When the module ends the process, the subscription goes on
after the next start.

### Dev modules

For local development, point the server at one or more local module directories
(colon-separated absolute paths). They load as `dev: true`, served from their own
`dist/` with `Cache-Control: no-cache`, and are **not** written to the installed
modules state — rebuild and reload without reinstalling.

```bash
PROFITMAKER_DEV_MODULES=/abs/path/to/module-a:/abs/path/to/module-b \
DATABASE_URL=postgres://USER@localhost:5432/profitmaker API_TOKEN=test-token \
bun src/index.ts   # from packages/server
```

## Management API

All `/api/modules/*` routes require auth (Bearer `API_TOKEN` or a user session),
same as the rest of `/api/`. The bundle/asset routes under `/modules/*` are
**public** (a browser `<script>` loads them unauthenticated), matching the
host's static-asset design. The **lifecycle routes** (`install`, `enable`,
`disable`, `upgrade`, uninstall) carry an additional admin gate — see
[Module admin authorization](#module-admin-authorization) below.

| Method & path | Body | Description |
|---------------|------|-------------|
| `GET /api/modules` | — | `{ modules: InstalledModule[], apiVersion, viewer }`. |
| `GET /api/modules/search?q=` | — | The terminal's own list, then the npm registry for `keywords:profitmaker-module` (+ `q`); returns `{ results: [{ name, version, description, keywords, source }], npmError? }`. `source` is `catalog` or `npm`. When npm does not answer, the own list is the result and `npmError` says why; with nothing in the list either, `502`. |
| `POST /api/modules/install` | `{ name, version? }` or `{ url }` | Install from [one of the three sources](#where-a-module-comes-from), validate, start. Sets `pendingRestart` if other code of the same package already ran. `name` is validated against the npm name grammar (rejected with 400 otherwise). |
| `POST /api/modules/:id/enable` | — | Start the module at runtime. |
| `POST /api/modules/:id/disable` | — | Stop it (clears jobs, removes routes). |
| `POST /api/modules/:id/upgrade` | — | The version of the terminal's own list when that is newer, else `bun update` from npm; sets `pendingRestart` if the old code already ran, else starts the new one. A module from a link is upgraded by installing the link of its new version. |
| `DELETE /api/modules/:id` | — | `bun remove`; stops it, sets `pendingRestart`. |
| `ALL /api/modules/:id/*` | — | Dispatch to the module's own routes (prefix stripped). |
| `GET /modules/:id/bundle.js` | — | Frontend ESM bundle (`application/javascript`, no-cache). Public. |
| `GET /modules/:id/style.css` | — | Frontend stylesheet (`text/css`, no-cache). Public. |
| `GET /modules/:id/assets/*` | — | Other bundle assets (path-traversal guarded). Public. |

`InstalledModule`: `{ id, npmName, version, enabled, dev?, pendingRestart?, error?, sourceUrl?, manifest }`.
`viewer`: `{ canManage: boolean }` — whether THIS caller may use the lifecycle
routes, computed from the verified identity only: `true` solely for the SSO
admin-role path. An operator token does not set it (the token authorizes each
request separately, so clients combine `canManage` with their own saved-token
state).

`$BASE` below is your terminal server — `localhost:3001` for local dev, or your
deployed host (e.g. the production API `https://profitmaker-api.marketmaker.cc`).

```bash
BASE=https://profitmaker-api.marketmaker.cc   # or localhost:3001 for local dev
# list
curl -H 'Authorization: Bearer <token>' $BASE/api/modules
# install (also needs an admin credential — see below)
curl -X POST -H 'Authorization: Bearer <token>' -H 'X-Modules-Admin-Token: <admin-token>' \
  -H 'Content-Type: application/json' \
  -d '{"name":"profitmaker-module-example"}' $BASE/api/modules/install
# the same from the link of an archive, without npm: the body is
#   {"url":"https://example.com/profitmaker-module-example-1.0.0.tgz"}
# call a module route
curl -H 'Authorization: Bearer <token>' $BASE/api/modules/example/hello
```

### Module admin authorization

Installing a module downloads an arbitrary package and imports it into the
server process, where it runs unsandboxed with the server's privileges. Module
lifecycle is therefore an **operator action**, and the lifecycle routes accept
exactly two caller classes:

1. **Operator shared secret** — the `X-Modules-Admin-Token` header matching env
   `MODULES_ADMIN_TOKEN`. Serves self-hosted installs and CI, where there is no
   SSO deployment to lean on. The header is separate from `Authorization`, which
   still carries the caller's normal bearer token.
2. **SSO admin** — a verified SSO JWT carrying role `admin` or `superuser` for
   service `MODULES_ADMIN_SERVICE` (default `profitmaker`). Grant the role in the
   auth-service admin UI (`PUT /api/v1/admin/users/:id/role`, service
   `profitmaker`); it is read from the verified token, so a grant or revocation
   takes effect at the caller's next token.

Local sessions and `API_TOKEN` callers carry no roles and remain token-path
only; a plain `user` role is likewise denied. The gate fails closed:

| Caller state | Result |
|--------------|--------|
| No admin role and `MODULES_ADMIN_TOKEN` unset | `503` — module management disabled |
| `MODULES_ADMIN_TOKEN` set but header missing or wrong | `403` — operator credential required |

Read-only routes (`GET /api/modules`, search) and module dispatch
(`/api/modules/:id/*`) are unaffected — any authenticated caller.

## Frontend modules

A module's widgets are written against `@profitmaker/module-sdk/v2`. A widget is
a `mount(el, ctx)` function. It draws into a plain element with any framework,
or none, and returns how to dispose. The host shares no framework, no stores and
no globals with it, so a module bundles what it uses (Solid, Preact, lit, plain
DOM).

**Manifest:** ask for the widget API with `"minTerminalApi": ">=2.0.0"`. The
terminal loads only frontends whose range admits 2.0.0. When a module does not
load, the Module Store names the reason on its row.

```ts
// src/frontend/index.ts — the bundle's default export
import { defineModule, defineWidget } from '@profitmaker/module-sdk/v2';

const ticker = defineWidget({
  type: 'example.ticker',          // always '<moduleId>.<name>'
  title: 'Ticker',
  defaultSize: { width: 320, height: 160 },
  mount(el, ctx) {
    // Called at once and on every group change; signal aborts on the next change and on close.
    return ctx.group.subscribe((group, signal) => {
      if (!group?.symbol || !group.exchange) return void (el.textContent = 'Pick an instrument');
      el.textContent = 'Loading…';
      ctx.command<{ last: number | null }>('market.ticker', { exchange: group.exchange, market: group.market ?? 'spot', symbol: group.symbol }, { signal })
        .then((t) => (el.textContent = `${group.symbol}: ${t.last ?? '—'}`))
        .catch(() => undefined); // aborted: a newer group is on screen
    });
  },
});

export default defineModule({ id: 'example', widgets: [ticker] });
```

With Solid, `@profitmaker/module-sdk/solid` turns a component into `mount`
(`solidWidget(Component)`) and gives the group as a signal with the current
`AbortSignal` (`useGroup(ctx)`). The module bundles its own `solid-js` 2.

### `WidgetContext`

| Member | What it does |
|---|---|
| `moduleId`, `widgetId`, `type` | Who is asking. |
| `config()`, `setConfig(patch)`, `onConfig(fn)` | The widget's saved config. It is synced to the server and other tabs, and `onConfig` hears those changes too. |
| `group.current`, `group.subscribe((group, signal) => …)` | The group's exchange, market, symbol and account. `signal` aborts when the group changes and when the widget closes. Pass it to every request made for that group (#207). |
| `command(name, input, { signal })` | Runs a command of the catalog (`GET /api/v2/commands`, the MCP tools) as the user. **Trade commands are refused** (orders, leverage, transfers). A module proposes; the user places orders in the terminal. |
| `market(key, onData)` | Live ticker, order book, trades or candles. The subscription is shared with every widget on the same key and closed by the returned function or with the widget. |
| `fetch(path, init)` | The module's own backend under `/api/modules/<id>`, with the user's sign-in. The module never sees the token. |
| `theme.mode()`, `theme.onChange(fn)` | `dark` or `light`. The terminal's CSS variables (`var(--…)`) apply inside the widget, so a widget can follow the theme without reading it. |
| `notify(kind, title, message?)` | A toast and an entry in the terminal's notifications. |
| `reveal()` | Brings the widget's window back when it is collapsed, for an alert the user should see. |

A definition may also have `settings(el, ctx)`, mounted the same way in the
settings drawer. Only widgets that have it show a settings button in the header.

Everything a widget opens through `ctx` closes when the widget closes: group
listeners (their signals abort), config and theme listeners, and market
subscriptions. A `mount` that throws shows its error in the window and leaves
the rest of the terminal running. For live values of its own, a module lets the
widget ask its backend again (`ctx.fetch` on a timer that `dispose` clears).

### Loading

After the sign-in the page asks `GET /api/modules`, and for each enabled module
with a frontend that the user did not hide it adds the stylesheet
(`/modules/<id>/style.css`), imports `/modules/<id>/bundle.js` and registers the
widgets of its default export. They appear in the add menu under **Modules**. Each
module loads on its own: one that fails is named in the Module Store with the
reason, the others go on.

A saved widget whose module is missing, disabled or hidden shows a placeholder
with a remove button. The dashboard keeps it, so it draws again when the module
is back.

### Look

The terminal's theme reaches a widget through CSS variables (`var(--…)`), so a
widget that uses them follows the theme and the light and dark modes. The
variables are in [theming.md](theming.md): use those names only, a variable that
is not in the table has no value. A stylesheet of the module's own
(`frontend.style`) is loaded once per version; prefix its selectors with the
module id, or they reach the terminal and other modules.

### Moving a module from SDK 1

SDK 1 widgets were React components that shared React with the client of versions
before 4.0. The terminal refuses such a bundle and says so in the Module Store.

1. Import `defineModule` and `defineWidget` from `@profitmaker/module-sdk/v2` (SDK 3) instead of the package root. Give each widget a `mount` instead of `Component`.
2. Replace the hooks with the context:
   - `useWidgetGroup` becomes `ctx.group.subscribe`, which also gives you the abort signal;
   - `useMarketData` becomes `ctx.market`;
   - `api.fetch` becomes `ctx.fetch`;
   - `updateConfig` becomes `ctx.setConfig`.
3. Drop the vite preset that took React from the host, and bundle your framework instead. A React widget can stay React: render it into `el` with the module's own copy.
4. In a backend, `ctx.io` is gone: let the widget ask with `ctx.fetch`.
5. Set `"minTerminalApi": ">=2.0.0"`.

## Build and publish

A module is built with whatever toolchain you like. The template uses Vite for the
frontend and `bun build` for the backend:

```bash
bun run build:frontend   # vite, library mode -> dist/frontend/index.js
bun run build:backend    # bun build src/backend/index.ts --target=bun --outdir dist/backend
```

The frontend is an ES module bundle with one default export (`build.lib`,
`formats: ['es']`, entry `src/frontend/index.ts`). Add `@solidjs/vite-plugin` for
Solid 2. Do not mark anything external: the bundle carries its framework.

Pack it and put the file where the server can download it, for example in a
GitHub Release:

```bash
bun pm pack                                      # -> profitmaker-module-example-1.0.0.tgz
gh release create v1.0.0 profitmaker-module-example-1.0.0.tgz
```

An operator then installs it by the link of that file. An archive needs no SDK on
npm: the bundles carry what they use, and `devDependencies` are not installed.

`npm publish` works as well and adds the module to the search of every terminal
(keep the `profitmaker-module` keyword). Inside this monorepo reference the SDK as
`workspace:*` in `devDependencies`.

## Module Store (UI)

The **Module Store** widget (`system.moduleStore`) manages modules without leaving
the terminal. It has three tabs:

- **Built-in**: every widget that ships with the terminal, each with a switch. Off
  takes it out of your add menu; widgets already on a dashboard stay. The Module
  Store itself cannot be switched off, because nothing else could switch a widget
  back on.
- **Installed**: the installed modules with their version, **dev** and **restart
  pending** marks and the error when one did not load. The switch "for me" shows or
  hides a module for you. Disable for everyone, Upgrade and Uninstall are there for
  a caller who may manage modules: `viewer.canManage` from the server, or an
  operator token entered with the key button at the top right.
- **Browse**: the terminal's own modules and those npm has for
  `keywords:profitmaker-module`, with Install, or Upgrade when a newer version is
  there. Below the list, a caller who may manage modules can paste the link of an
  archive. Every install asks first. The widgets of a new module appear at once,
  without a reload.

The switch of a built-in widget and the switch "for me" are preferences of one user, not
operator actions: they run no code and need only a sign-in. They are the user
settings `builtinWidgets.disabled` (widget types) and `modules.disabled` (module
ids). Hiding a module does not stop its backend, which keeps running for everyone.
