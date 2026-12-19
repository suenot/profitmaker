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
