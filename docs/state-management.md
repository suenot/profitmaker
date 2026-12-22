# State management

How the page keeps what a person set up: dashboards, groups, preferences. Market
and account data is live data, not state; [packages/web/README.md](../packages/web/README.md#market-and-account-data)
describes it.

## Where the truth is

| Who | Source of truth |
|---|---|
| Signed in | the server; the page is a live copy |
| Not signed in | the browser |

A change is applied in the page at once, saved in IndexedDB and, when signed in,
sent to the server as a [command](api-v2.md#commands). Every other open page of
the user gets it as a `state:changed` event.

## Documents

The state is split into documents (`packages/web/src/state`). Each is a Solid
store whose plain data is saved in IndexedDB (database `profitmaker`), so the
terminal opens as it was left before the server answers.

| Document | What it holds | On the server |
|---|---|---|
| `workspace` | dashboards with their widgets, the tab on screen | yes |
| `groups` | instrument groups, the selected group | yes |
| `user-settings` | a copy of the user's settings, for its owner only | yes |
| `prefs` | time zone, µs or ms, appearance, dismissed hints | no |
| `connection` | the server's address and how market data is fetched; never the token | no |
| `hotkeys` | trading hotkeys of the Scalper and DOM Ladder | no |
| `notifications` | the notification history, newest first, at most 100 | no |
| `deals` | deals put together from own fills | no |

A widget's own settings live in its `config`, inside `workspace`, so they are
saved on the server and reach other pages and agents like any other change.

## The document host

`packages/web/src/persist/host.ts` saves and loads every document the same way:

```ts
const doc = host.define<WorkspaceDoc>({
  name: 'workspace',
  version: 1,
  initial: () => ({ dashboards: [], active_dashboard_id: null }),
  load: loadWorkspace, // checks saved data and moves older versions
});

doc.state.dashboards;             // a Solid store: read it in JSX, memos and effects
doc.update((d) => {               // change a draft: saved, and sent to the other tabs
  d.active_dashboard_id = id;
});
```

- **Writes** wait 150 ms for more changes, 1 s at most. All changed documents go
  in one transaction. The page writes at once when it is hidden or closed.
- **Tabs** follow each other through `BroadcastChannel`. A tab reads what another
  tab saved and matches items by `id`. Its own unsaved changes of a document win.
- **Old or broken data** goes through `load`, which checks it field by field. A
  document it cannot read starts from its initial value; the others are not
  affected.
- **No IndexedDB** (a private window of some browsers): the state lives in memory
  until the page closes.

## Rules

**Decide inside the draft.** Solid 2 commits a write on a microtask: a read of
`state` right after `update` sees the old value, the next draft already sees the
new one.

```ts
// Right: the check and the change see the same data
doc.update((d) => {
  if (d.dashboards.some((x) => x.id === id)) d.active_dashboard_id = id;
});

// Wrong: `state` may be a write behind
if (doc.state.dashboards.some((x) => x.id === id)) doc.update((d) => { d.active_dashboard_id = id; });
```

**Read a widget's settings through its schema.** `readConfig`
(`packages/web/src/widgets/config.ts`) takes each field when it is valid and the
default when it is missing, old or foreign, so a config written by an agent or an
older version cannot break a widget.

**Change the shape with a version.** Raise the document's `version` and move the
older one in `load`; `state/deals.ts` is an example.

**No secrets in documents.** Sign-ins and the API token of a server are in
`localStorage`, outside the documents. Exchange keys never reach the page
([key-sources.md](key-sources.md)).

## Live sync

`packages/web/src/sync/bus.ts` keeps the page and the server the same:

- After the sign-in it loads dashboards, groups and settings, and the server wins.
  A server with nothing saved gets the local workspace once.
- Commands about one item go in order. Window frames go in one batch after a short
  pause; until the server confirms a frame, no answer or event moves the window
  back.
- An event caused by this page (`origin`) or older than the last one seen
  (`rev`) is skipped.
- After a reconnect the page loads the state again.

## Data of older versions

Until 4.0 the terminal was a React page that kept its state in `localStorage`. The
first start after an update moves it into the documents and deletes the old keys
once the result is saved in IndexedDB (`state/legacy.ts`).
