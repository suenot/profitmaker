# AGENTS.md — building a Profitmaker module

Operational guide for an agent (or human) creating, building, dev-loading,
publishing, and installing a Profitmaker terminal module, using this template as
the starting point. Pair this with `docs/modules.md` (API reference) at the repo
root.

## Mental model

A module is an npm package whose `package.json` has:
- the `profitmaker-module` keyword (how the store discovers it), and
- a `profitmaker` key — the **manifest**, validated by the host against
  `ModuleManifestSchema` from `@profitmaker/module-sdk`.

A module may ship a **frontend** (a widget bundle), a **backend** (an Elysia
plugin + background services), or both. The host:
- mounts the backend plugin under `/api/modules/<id>` (auth-protected),
- serves the frontend bundle at `/modules/<id>/bundle.js` (public),
- gives the backend a `BackendModuleContext` (log, storage, jobs, ccxt, providers).

### Module flavors

- **Widget module** — ships a frontend bundle with one or more widgets.
- **Backend/service module** — ships backend routes + background jobs (this
  template's `example`).
- **Provider module** — registers a server-side data/trading provider via
  `ctx.providers.register(factory)`, so the terminal can serve market data from
  something other than the built-in `ccxt` (including a native napi/Rust binding).
  Declares the `provider` permission. See `examples/provider-module` and
  `docs/modules.md` → *Provider modules*. A module can combine flavors.

## 1. Scaffold

```bash
cp -r templates/module-template my-module
cd my-module
```

Edit `package.json`:
- `name` — `profitmaker-module-<id>` (or scoped `@you/profitmaker-module-<id>`).
- keep the `profitmaker-module` keyword.
- `profitmaker.id` — lowercase kebab-case, unique. This is your `<id>` in URLs
  and in widget types (`<id>.<widget>`).
- `profitmaker.frontend` / `profitmaker.backend` — drop whichever half you don't
  ship (the manifest requires at least one).
- If you publish outside this monorepo, change `@profitmaker/module-sdk` from
  `workspace:*` to a real version (e.g. `^3.0.0`).

## 2. Build

```bash
bun install
bun run build
```

Produces `dist/frontend/index.js` (+ `style.css`) and `dist/backend/index.js`.

Verify the build output exists:

```bash
ls dist/frontend/index.js dist/backend/index.js
bun run typecheck      # tsc --noEmit against the SDK types
```

## 3. Dev-load into a running terminal (no publish)

Build first, then point the server at the module's absolute path. It loads as a
dev module (`dev: true`), served from `dist/` with `Cache-Control: no-cache`, so
you can rebuild and reload without reinstalling.

```bash
# from packages/server:
DATABASE_URL=postgres://USER@localhost:5432/profitmaker \
API_TOKEN=test-token \
PROFITMAKER_DEV_MODULES=/abs/path/to/my-module \
bun src/index.ts
```

Multiple modules: colon-separate the paths
(`PROFITMAKER_DEV_MODULES=/a:/b`).

### Verify the backend (works today)

These run verbatim against this template (id `example`); set `MODULE_ID` to your
own id when you change it.

```bash
TOKEN=test-token
B=localhost:3001
MODULE_ID=example

# 1. module is listed
curl -s -H "Authorization: Bearer $TOKEN" $B/api/modules | grep "\"id\":\"$MODULE_ID\""

# 2. a backend route answers (route is root-relative in code: .get('/hello'))
curl -s -H "Authorization: Bearer $TOKEN" $B/api/modules/$MODULE_ID/hello

# 3. the persisted state route answers
curl -s -H "Authorization: Bearer $TOKEN" $B/api/modules/$MODULE_ID/state

# 4. the frontend bundle + stylesheet are served (public, no auth)
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' $B/modules/$MODULE_ID/bundle.js
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' $B/modules/$MODULE_ID/style.css

# 5. toggle lifecycle (disable -> route 404 -> enable)
curl -s -X POST -H "Authorization: Bearer $TOKEN" $B/api/modules/$MODULE_ID/disable
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $TOKEN" $B/api/modules/$MODULE_ID/hello   # -> 404
curl -s -X POST -H "Authorization: Bearer $TOKEN" $B/api/modules/$MODULE_ID/enable
```

### Verify the frontend (in the browser)

Run the server dev-loaded as above, and open the SolidJS terminal
(`bun run dev` in `packages/web`), connected to that server.

1. **Widget in the menu.** Right-click the workspace. The add menu shows a
   **Modules** section with **Example Hello**.
2. **Renders live data.** Add it to a group that has an exchange and a symbol.
   The widget shows `exchange · symbol`, the ticker `last` (`ctx.market`) and
   `backend heartbeat: <n>`. The heartbeat is read from `/state` every 10 s.
3. **Settings persist.** Click the widget's gear and edit **Label**. The title
   follows it (`ctx.onConfig`), and the label survives a reload.
4. **Hide or disable.** In the **Module Store** (Installed tab), switch the
   module off **for me**, or disable it for everyone as an operator. The widget
   leaves the add menu, and an open one says its module is not loaded. Switch
   it back on and it renders again.
5. **Hot-reload.** Edit `src/frontend/index.ts`, run `bun run build` and reload
   the page. Dev modules are served with `Cache-Control: no-cache`.
6. **A refusal says why.** A bundle built with SDK 1 (React), or a manifest
   whose `minTerminalApi` excludes 2.0.0, is not loaded. The Module Store row
   gives the reason.

## 4. Publish

```bash
# bump version in package.json, then:
npm publish
```

Requirements the store enforces on install:
- the `profitmaker-module` keyword is present,
- `package.json.profitmaker` validates against the manifest schema,
- `profitmaker.minTerminalApi` admits the terminal's API version, 2.0.0 (ask for `>=2.0.0`).

## 5. Install into a terminal

Against any terminal server — `localhost:3001` locally, or a deployed host such
as the production API `https://profitmaker-api.marketmaker.cc`:

```bash
BASE=https://profitmaker-api.marketmaker.cc   # or localhost:3001 for local dev
curl -X POST -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' \
  -d '{"name":"profitmaker-module-<id>"}' $BASE/api/modules/install
```

Or pin a version: `{"name":"...","version":"1.2.3"}`. You can also install from
the in-terminal **Module Store** widget (Browse tab → Install).

Lifecycle after install:
- `POST /api/modules/<id>/enable` / `.../disable` — start/stop at runtime, no
  restart.
- `POST /api/modules/<id>/upgrade`, `DELETE /api/modules/<id>` — run the npm
  operation and set `pendingRestart`; the new/removed code only fully applies
  after a server restart (Bun cannot evict an already-imported ES module).

## Gotchas

- **Routes are root-relative.** Define `.get('/hello')`, not
  `.get('/api/modules/<id>/hello')`. The host strips the mount prefix.
- **Bundle what you use.** The SDK shares no framework with the terminal: plain
  DOM (this template), Solid 2 (`@profitmaker/module-sdk/solid` and
  `@solidjs/vite-plugin`) or anything else goes into your bundle.
- **Live data from your backend is a route.** Poll it like this template's
  `/state`, or stream it as server-sent events and read the body of
  `ctx.fetch` (`modules/listing` does that).
- **No orders from modules.** `ctx.command` refuses trade commands; propose,
  and let the user place orders in the terminal.
- **Storage is per-module JSON.** `ctx.storage` persists to a single file under
  the server's modules dir; treat it as small key/value state, not a database.
- **Jobs are auto-cleared on stop/disable.** Still return cleanly from `stop()`.
- **Declare every `permission` you use.** The store shows them to users, and the
  server gates `ctx.ccxt` (`market-data`; `private-data` or `orders` with API
  keys), `ctx.storage`, `ctx.jobs` and `ctx.providers.register` (`provider`) on
  them: an undeclared call throws `ModulePermissionError`. On a demo server
  `ctx.ccxt.getInstance` and `ctx.providers.register` throw `NotSupported`
  whatever the permissions.
