# Stack trial for the SolidJS 2 port

Issue #199, part of the port tracked in #196. Date: 2026-12-19.

The trial code lives on the branch
[`spike/199-solid2-stack`](https://github.com/suenot/profitmaker/tree/spike/199-solid2-stack/spikes):

- `spikes/solid2-stack`: a small terminal on the stack picked for `packages/web`. It has three windows on `@profitmaker/wm-core`, 100,000 demo trades in a virtual list, a night-vision chart, IndexedDB persistence, a router and Kobalte widgets.
- `spikes/bun-runtime`: probes for Bun APIs and for Elysia with zod.

All numbers come from single runs on an Apple Silicon laptop. Read them as orders of magnitude, not benchmarks.

## Verdict

Every package below works with Solid 2 and passes the checks. No package needs to be replaced.

| Area | Package, pinned version | Result |
|---|---|---|
| UI runtime | `solid-js`, `@solidjs/web` 2.0.5 | Works. Dev build warns about store writes that copy objects (see below). |
| Build | `vite` 8.4.4 (Rolldown), `@solidjs/vite-plugin` 3.0.1 | Production build in about 0.35 s (2,523 modules). |
| Router | `@solidjs/router` 2.0.1 | Works. The API changed (see below). |
| Dialogs, menus, select, tooltip | `@kobalte/core` 2.1.1 | All four work with keyboard and pointer. |
| Toasts | `solid-sonner` 1.0.0 | Works. Its CSS must be imported by hand. |
| Styles | `tailwindcss`, `@tailwindcss/vite` 4.3.5 | `@theme` tokens and `@apply` inside `@layer components` work. |
| Virtual lists | `@tanstack/virtual-core` 3.22.2 + own Solid 2 binding | 100,000 rows with fewer than 100 rows in the DOM. Scrolling to row 50,000 works. |
| Icons | `lucide` 1.94.0 + own `<Icon>` | Tree-shaken: 380 B gzip for three icons. |
| Chart | `night-vision` 0.4.0 | Renders inside a Solid component and loads as a lazy chunk. |
| Browser storage | `idb` 8.0.4 | Saves the layout after a move and restores it after a reload. |
| Schemas | `zod` 4.6.7 | Loads only as a lazy chunk on the client. Elysia 1.4 validates request bodies with it. |
| Windows | `@profitmaker/wm-core` | Drag, snap, resize and z-order work in a real browser. |
| Type check | `bun check` (TypeScript 7) | 31 files in about 0.1 s. |
| Unit tests | `vitest` 5.1.2, `jsdom` 31.3.0, `@solidjs/testing-library` 1.0.0-rc.2, `fake-indexeddb` 6.2.9 | 8 tests in 1.5 s. |

`@solidjs/vite-plugin` 3.0.1 replaces `vite-plugin-solid`. It wraps the native compiler `@solidjs/compiler` 2.0.4, needs Node 22.12 or later and accepts Vite 8 or 9.

## Rules for the port

These rules come out of the trial. `packages/web` should follow them.

- **Router 2.0.** There is no `<Route>` and no `<A>`. `createRouter({ routes })` returns the provider component, which renders the layout through a function child. Links are plain `<a href>`: the router intercepts them and marks the active link with `aria-current`. Route components load with `lazy()`.
- **Vitest.** Set `test.environment: 'jsdom'` in the Vite config.
- **Store writes.** Assign leaves on the draft (`w.position.x = x`). Replacing a nested object with a copy makes every reader of it run again; the dev build warns with `IMMUTABLE_UPDATE_IN_STORE`. To replace a whole document, such as a layout reset or server data, use `setStore(reconcile(next))`. It matches array items by `id`, so unchanged windows keep their readers. A store never writes into the object it was created from (checked for leaf writes and `reconcile`), so defaults need no defensive copy.
- **Persistence.** A store proxy cannot be structured-cloned. Write `snapshot(store)` to IndexedDB, and track the whole tree with `deep(store)` in the effect that schedules the write.
- **Effects.** `createEffect(compute, apply, { defer: true })` has two phases. Writes commit on a microtask; call `flush()` to read the result at once. Call setters from event handlers, effect apply callbacks or `onSettled`.
- **Mount-time setup.** Create imperative widgets (the chart, the virtualizer) in `onSettled` and return the cleanup.
- **Toasts.** Import `solid-sonner/styles.css` once in the entry file; the library does not inject it.
- **Virtual lists.** virtual-core 3.22 measures the scroll element with `clientWidth` and `clientHeight`. jsdom returns 0 for both, so tests stub them.
- **Icons.** Framework-free `lucide` icon nodes render through `dynamic()` from `@solidjs/web`, which creates the children in the SVG namespace.
- **Kobalte.** Import each component from its own path (`@kobalte/core/dialog`). Four components with their dependencies (`@floating-ui`, `@solid-primitives`) cost about 46 kB gzip. In the spike they load with the lazy UI page, not on first paint.
- **Chart precision.** night-vision shows 11 price decimals by default. Phase 4 sets the precision from the market info.

## Bundle size

Production build, gzip level 6.

The first load of `/` is **81.5 kB**: 74.7 kB of JS and 6.7 kB of CSS. zod, Kobalte and night-vision are not part of it.

The table below gzips each package on its own, so the numbers add up to more than the merged chunks.

| Package | gzip | Loaded |
|---|---|---|
| `@solidjs/signals` (the Solid 2 reactive core) | 31.5 kB | first load |
| `@solidjs/web` | 8.1 kB | first load |
| `solid-js` | 1.8 kB | first load |
| `@solidjs/router` | 9.0 kB | first load |
| `solid-sonner` | 10.4 kB + 3.0 kB CSS | first load |
| `@tanstack/virtual-core` | 12.1 kB | first load |
| `idb` | 1.3 kB | first load |
| `lucide` (three icons) and `<Icon>` | 0.9 kB | first load |
| app code and CSS | 5.7 kB + 3.7 kB CSS | first load |
| `zod` | 23.6 kB | on demand |
| `@kobalte/core` (four components) with `@floating-ui` and `@solid-primitives` | about 46 kB | on demand |
| `night-vision` | 110.7 kB | on demand |

The Solid 2 runtime is about 41 kB gzip, close to React 18 with ReactDOM. Solid 1 was about 7 kB. The gain from the port is update cost, not download size.

To split a Rolldown build by package (`analyze.config.ts` in the spike), set `includeDependenciesRecursively: false` in `codeSplitting`. Without it, shared dependencies such as `solid-js` join the first group that imports them.

## Browser checks

`e2e/run.py` in the spike drives the app in headless Camoufox. All 18 checks pass on both the dev server and the production build:

| Check | What it proves |
|---|---|
| Virtual list | Fewer than 100 rows in the DOM for 100,000 items. Scrolling to 50,000 shows row 50,000. |
| Chart | The canvas has a size. |
| Drag | `transform` moves the frame during the gesture. The store is written once at the end, the window snaps to its neighbour's right edge (x = 400), and the transform is cleared. |
| Persistence | The layout survives a reload (IndexedDB). |
| Resize | The south-east handle grows the window by 40 × 30 px (within 1.5 px). |
| Focus | A click brings the window to the front. |
| Lazy zod | The zod chunk is requested only after "Validate layout". |
| Reset | The default layout comes back. |
| Router | Navigation, `aria-current`, then Back. |
| Kobalte | The dialog closes on Escape. A menu item shows a toast. Select changes the value. The tooltip shows on hover. |
| Console | No errors and no app warnings. Firefox notes the virtual list's scroll-linked positioning, which is expected. |

Frame time while dragging a window through 90 pointer moves: p50 8.3 ms, p95 9.1 ms, max 9.2 ms. The headless browser runs at 120 Hz, so this is one frame per move.

## Bun 1.4.5

| Check | Result | Decision |
|---|---|---|
| `bun install --frozen-lockfile` | Passes. The lockfile does not change. | Move to Bun 1.4.5 locally, in CI and in Docker (Phase 1). |
| `bun run test` (existing vitest suites) | 1017 tests pass in 7.96 s. | None needed. |
| `bun check` against `tsc` | 5 to 23 times faster (table below). | Use `bun check` in every package except `packages/client`, which stays on tsc 5 until it is removed (23 TypeScript 7 errors in 9 files). |
| Server suite under `bun test` | 84 pass, 52 fail, 21 errors. `vi.hoisted`, `vi.resetModules` and `vi.unstubAllGlobals` are missing. | The server stays on vitest. |
| `Bun.password` | Its bcrypt matches `@node-rs/bcrypt` only for passwords up to 72 bytes. | Keep `@node-rs/bcrypt`. |
| `Bun.secrets` | Stores, reads and deletes a value in the macOS Keychain. | Use it for exchange keys in local mode (Phase 7). |
| `Bun.sql` against postgres.js | Same speed: about 126 ms for 2,000 inserts. Both drop microseconds from `timestamptz` and return `bigint` as a string. | Keep postgres.js. Store microseconds in `bigint` `*_us` columns. |
| drizzle 0.45 `bun-sql` driver | Shifts timestamps by the time zone and loses microseconds. | Keep drizzle on the `postgres-js` driver. |
| `bun build --compile` (CLI) | A working 89.8 MB binary in 0.33 s. | Possible, but not needed while the local install builds from source with Bun (Phase 7). |
| oxlint 1.98, default rules | 142 warnings on the whole repo in about 0.2 s, 132 of them in the client. eslint takes 2.6 s for the client alone (230 warnings). | Use oxlint, because typescript-eslint does not support TypeScript 7 yet. eslint stays for the client until it is removed. |

`tsc --noEmit` against `bun check`, in ms:

| Package | tsc 5 | bun check |
|---|---|---|
| types | 1201 | 147 |
| wm-core | 765 | 151 |
| sdk | 844 | 150 |
| cli | 1310 | 179 |
| mcp | 1291 | 187 |
| server | 2785 | 218 |
| client | 5539 | 238 |
| modules/listing | 1497 | 163 |
| templates/module-template | 1152 | 153 |
| examples/provider-module | 835 | 149 |

TypeScript 7 needs four config changes:

1. `baseUrl` is removed (TS5102). Drop it; `paths` resolve from the tsconfig file.
2. Side-effect CSS imports need a declaration (TS2882): `declare module '*.css'` or `vite/client` types.
3. `types` defaults to `[]`. List `bun` or `vite/client` explicitly.
4. `Array.prototype.at` needs `lib` ES2022 or later.

The spike branch applies 1 to 3 where they blocked `bun check`. The client keeps its 23 errors until it is removed.

## Schema library (decision 8, re-checked)

The test schema is an object with a string and a number, plus `safeParse`. Sizes are minified by `bun build`, gzip level 9:

| Library | gzip | Standard Schema | JSON Schema |
|---|---|---|---|
| `zod` 4.6.7 | 24.5 kB | yes | built in (`z.toJSONSchema`, draft 2020-12) |
| `zod/mini` 4.6.7 | 4.6 kB | yes | built in |
| `valibot` 1.6.0 | 1.2 kB | yes | separate package |
| `arktype` 3.0.11 | 129.8 kB | yes | built in |
| `typebox` 1.4.10 | 27.9 kB | no | the schema is JSON Schema |
| `@sinclair/typebox` 0.34.52 | 13.9 kB | no | the schema is JSON Schema |

Elysia 1.4.32 (the server's version) accepts a zod 4 schema as a route `body`. It returns 200 for valid input. For invalid input it returns 422 with `"Invalid input: expected string, received number"`. A 16-digit `ts_us` survives the JSON round trip.

Decision 8 stands: zod 4 is the single schema source in `@profitmaker/types`. The client imports contract types only. It loads schemas on demand at trust boundaries, such as layout import, storage migration and module manifests; there they cost one 24 kB chunk. If a validation path on the client ever runs on every message, `zod/mini` is the fallback. TypeBox schemas are not Standard Schema, so the MCP SDK would still need zod next to them.

## Not covered here

- MCP server SDK 2.x with zod schemas, Elysia `.ws` pub/sub, and `bun:sqlite` with drizzle: Phase 1.
- `Bun.spawn({ terminal })` for the agent's terminal sessions: Phase 7.
- Load time, memory over time and frame time with real widgets: `metrics.md` (Phase 0, against the React client).
