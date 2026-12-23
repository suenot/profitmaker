# profitmaker-module-example

A reference Profitmaker terminal module. Copy this directory to start your own
module. It ships both halves of a module:

- **Backend** (`src/backend/index.ts`): an Elysia plugin mounted under
  `/api/modules/example`. A 10 s heartbeat job persists a counter through
  `ctx.storage`, and a `/ticker` route uses CCXT.
- **Frontend** (`src/frontend/index.ts`): a widget
  (`example.hello`) in plain DOM. It shows its group's ticker through
  `ctx.market` and the heartbeat read from `/state`, and it has a settings
  panel for its label.

A module is a normal npm package whose `package.json` carries a `profitmaker`
key (the manifest) and the `profitmaker-module` keyword (the discovery key).

## Layout

```
module-template/
  package.json        # manifest (profitmaker key) + scripts + deps
  tsconfig.json
  vite.config.ts      # library build: one ES module + style.css
  src/
    backend/index.ts  # export default { start(ctx) }
    frontend/index.ts # export default defineModule({ id, widgets }) from /v2
    frontend/style.css
  dist/               # build output (gitignored in real modules)
    backend/index.js
    frontend/index.js
    frontend/style.css
```

## SDK dependency: `workspace:*` vs a version

This template lives inside the Profitmaker monorepo, so it references the SDK as
a workspace package:

```json
"devDependencies": { "@profitmaker/module-sdk": "workspace:*" }
```

When you copy this module **out** of the monorepo to publish it, replace
`workspace:*` with a real version range, e.g. `"^3.0.0"`. The SDK is only needed
at build time (`defineModule` and the types). The terminal shares nothing else
with the bundle, so a framework you use is bundled.

## Build

```bash
bun install
bun run build          # builds frontend (vite) + backend (bun build)
# -> dist/frontend/index.js, dist/frontend/style.css, dist/backend/index.js
```

`bun run build:frontend` is a Vite library build: one ES module whose default
export is `defineModule(...)`, and `style.css` beside it. The manifest asks for
`"minTerminalApi": ">=2.0.0"`, the current terminal API.

`bun run build:backend` bundles the Elysia plugin for the Bun runtime.

## Develop against a running terminal (no publish)

Point the server at this directory with `PROFITMAKER_DEV_MODULES` (colon-separated
absolute paths). The module loads as `dev: true`, served from its own `dist/`
with `Cache-Control: no-cache`.

```bash
# from packages/server, with the template built:
DATABASE_URL=postgres://USER@localhost:5432/profitmaker \
API_TOKEN=test-token \
PROFITMAKER_DEV_MODULES=/abs/path/to/templates/module-template \
bun src/index.ts
```

Verify (server on port 3001 by default; these use a custom port if you set `PORT`):

```bash
# installed list includes "example"
curl -H 'Authorization: Bearer test-token' localhost:3001/api/modules

# backend route — note the route is /hello in code, mounted under the prefix
curl -H 'Authorization: Bearer test-token' localhost:3001/api/modules/example/hello

# persisted heartbeat counter
curl -H 'Authorization: Bearer test-token' localhost:3001/api/modules/example/state

# frontend bundle (public, no auth)
curl localhost:3001/modules/example/bundle.js
```

## Routes are relative to root

Inside `start(ctx)` you return an Elysia plugin whose routes are **relative to
root**:

```ts
new Elysia().get('/hello', () => ({ ok: true }))   // NOT '/api/modules/example/hello'
```

The host mounts the plugin under `/api/modules/<id>` and strips that prefix
before dispatching, so the request `/api/modules/example/hello` arrives at your
plugin as `/hello`. From the frontend, call it through the widget context. The
path is relative to your module, and the user's sign-in goes with it:

```ts
ctx.fetch('/hello')
```

## Publish & install

```bash
bun run build && bun pm pack     # -> profitmaker-module-example-<version>.tgz
```

Put the file online, for example in a GitHub Release, and paste its https link in
the terminal's Module Store (Browse, Install from link). npm is not needed.

`npm publish` also works and adds the module to the search of every terminal (keep
the `profitmaker-module` keyword). Then install it by name, in the Module Store or
via the API:

```bash
curl -X POST -H 'Authorization: Bearer <token>' -H 'Content-Type: application/json' \
  -d '{"name":"profitmaker-module-example"}' localhost:3001/api/modules/install
```

See `AGENTS.md` for the full scaffold → build → dev-load → publish → install
loop, and `docs/modules.md` in the repo root for the API reference.