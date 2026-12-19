# @profitmaker/web

The Profitmaker terminal on SolidJS 2. It replaces `packages/client` (React)
after the cutover; until then both live in the monorepo. The port is tracked
in #196 and planned in `docs/port-solid/`.

```sh
bun run dev        # http://localhost:5173, talks to the server at VITE_SERVER_URL or localhost:3001
bun run build      # dist/
bun run test       # vitest (jsdom, fake-indexeddb)
bun run typecheck  # bun check
```

## How it talks to the server

The page knows one server: the Profitmaker server, which picks the data
providers. It reads `GET /api/runtime` first; a server on another contract
major asks the page to reload. Every state change is a command of the catalog
(`@profitmaker/types/contract`, `POST /api/v2/commands/:name`). The page
imports contract types only (`import type`), so zod is not in its bundle.

## Shell

`src/app/App.tsx` puts it together: the server gate (`shell/BackendGate.tsx`), the top bar with dashboard tabs, notifications, the appearance menu and the sign-in chip (`shell/TabNavigation.tsx`), the work area with the add-widget menu and the status bar (`shell/Terminal.tsx`), and two panels that load on first open (appearance, notification history). Widgets are frames until the window manager (Phase 3) and the widgets themselves (Phase 4) land.

Themes come from the themes catalog (themes.marketmaker.cc, kind `terminal`): `vite/themesPlugin.ts` reads it at build time and bundles the terminal themes, so the page paints without a request to another origin and works offline in the local install. `src/styles.css` maps the catalog variables to the Tailwind tokens (`terminal-*`, `brand`), and the viewer's choices (accent, price colors, corners, font, size, texture) are data attributes on `<html>`.

## Live sync

`src/server/stream.ts` keeps one WebSocket to `/api/v2/stream`; `src/sync/bus.ts` (the React client's SyncBridge) makes the page a live mirror of the user's state on the server:

- When the stream signs in, the page loads dashboards, groups and settings; the server wins. An empty server gets the local workspace once.
- A change made here is applied to the store at once and sent as a catalog command (over the stream, else HTTP). Commands to one item go in order, and an item created here takes the server's id when the create is answered. Widget frames are sent in one batch after a short pause.
- `state:changed` from other pages, MCP and the CLI is applied as it arrives; the page skips its own echo (`origin`) and stale events (`rev`, reset on every reconnect).
- `ui:command` (an agent driving the page through MCP) is carried out and answered with `ui:result`.
- The socket comes back after 1, 2 and 4 s, then every 60 s. A token the server refused is not tried again until it changes; a new token opens a new socket.

Sign-ins (`src/session`) are the React client's: several identities, one active, in localStorage `profitmaker.sso.sessions`, refreshed at start from the shared ecosystem cookie (auth.marketmaker.cc). The token goes only over https, to a loopback server or to the page's own origin.

## Market and account data

`src/data/client.ts` serves the widgets; it talks only to the server, which picks the providers.

- `data.market({ exchange, market, symbol, type, timeframe? })` returns a handle with accessors (`ticker`, `book`, `trades`, `candles`, `status`, `provider`, `isFallback`); call `release()` when done. One entry per key is shared and counted; the last release unsubscribes.
- Messages change raw data in place (sorted book sides, a ring of trades, merged candles); `version` moves at most once per animation frame. `book()`, `trades()` and `candles()` copy at most once per version; `bookRaw()` gives the live sides for a widget that draws them itself.
- Book deltas are checked by `seq`; a gap asks for a fresh snapshot.
- When the stream is down past its quick retries (1, 2, 4 s), entries poll REST v2 at the intervals of the `connection` document and say `isFallback`; the stream retries every 60 s and every entry subscribes again when it is back. Trade and candle history comes over REST when an entry starts.
- `data.account({ account_id, exchange, type: 'balances' | 'orders' })` polls REST v2 at the balance interval.

Times are integer µs (`*_ts_us`). `src/lib/time.ts` shows them in µs by default or ms on request (`prefs.time_unit`), never with more digits than the source measured.

## State

Each part of the state is a document: a Solid store whose plain data is saved
in IndexedDB (database `profitmaker`), so the terminal opens as it was left
before the server answers.

| Document | What it holds |
|---|---|
| `workspace` | dashboards with their widgets (contract shape), the tab on screen |
| `groups` | instrument groups, the selected group |
| `deals` | deals kept in this browser |
| `connection` | server URL and how market data is fetched; never the token |
| `hotkeys` | trading hotkeys of the Scalper and DOM Ladder |
| `notifications` | the notification history, newest first, at most 100 |
| `prefs` | time zone, µs or ms, appearance, dismissed hints |
| `user-settings` | a copy of the user's server settings, for its owner only |

- Writes are debounced (150 ms, at most 1 s while changes keep coming); all
  documents changed since the last write go in one transaction, and the page
  writes at once when it is hidden.
- Open tabs follow each other through `BroadcastChannel`: a tab reads the
  documents another tab saved and reconciles them by `id`. A tab with its own
  unsaved changes of a document keeps them.
- Solid 2 commits store writes on a microtask: a read of `state` right after a
  write sees the old value, the next draft sees the new one. Store actions
  therefore check and change inside the draft.
- Credentials stay out of IndexedDB: the API token is in localStorage
  (`profitmaker.apiToken`), as in the React client.

On the first start the page moves the React client's localStorage state into
these documents once (`src/state/legacy.ts`) and leaves the old keys for one
release, so a rollback finds them. `docs/port-solid/parity.md` lists every key
and where it went.
