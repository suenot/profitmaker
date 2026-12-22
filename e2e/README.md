# E2E: browser scenarios and reference screenshots

Browser tests of the web client on demo data. Each scenario drives the
terminal in Camoufox (headless Firefox), checks widget geometry and titles
step by step and takes screenshots. A run is compared with `e2e/reference/`,
which holds the screenshots and geometry of the React client. The SolidJS
client (#196, `--client web`) has to pass the same scenarios and match the
same reference before it replaces the React one.

The suite runs locally, not in CI: it needs PostgreSQL binaries and a browser
download.

## Commands

| Command | What it does |
|---|---|
| `bun run e2e -- setup` | Creates `e2e/.venv` with Camoucat (`e2e/requirements.txt`) and downloads its browser. Needs the internet once. |
| `bun run e2e` | Runs every scenario and compares the run with `e2e/reference/`. |
| `bun run e2e:update` | Runs every scenario and writes the run as the new reference. |
| `bun run e2e -- serve` | Starts the stack and keeps it up for 30 minutes (`--for <seconds>`), to write scenarios against. |
| `bun run e2e -- --client web` | Runs the scenarios on the SolidJS client (`packages/web`) and compares it with the same reference. |
| `bun run e2e -- agent` | Runs the `agent` scenario on a local install of the SolidJS client, with a stand-in for the agent host. Nothing is compared: it checks what the column does and leaves screenshots in `e2e/out/agent/`. |
| `bun run e2e -- perf` | Runs the window gestures on both clients, one after the other, and fails when the SolidJS client's frames are slower (`e2e/out/perf.json`, see `docs/port-solid/perf.md`). |

Flags: `--client react|web` picks the client under test (`react` by default), `--only a,b` runs the named scenarios, `--sqlite` stores the run in a SQLite file instead of Postgres, `--keep` keeps the temp dir.
`--update` writes the reference from the React client only, until the cutover.
`E2E_PYTHON` points the runner at another Python that has the packages of
`e2e/requirements.txt`.

Ctrl+C or SIGTERM stops a run: the steps in flight stop, then the stack is torn
down as after a normal run. If a part of it does not stop, the run keeps the
temp dir, prints its path and fails, even when every scenario passed.

Needs: Bun, Python 3.12 for `setup`, PostgreSQL 16 or later (`initdb` and
`pg_ctl` on PATH, in a Homebrew dir, or in `E2E_PG_BIN`).

## What a run starts

Everything listens on 127.0.0.1 and lives in a temp dir that the run removes:

- a throwaway Postgres cluster;
- an auth stub that signs each scenario in as its own user (cookie `pm_e2e_user`) with one paper account, and keeps the accounts a user adds, edits, shares (with `e2e+<name>@example.test`) and removes until the run ends. With `--client web` it is the separate key service too (`EXCHANGE_KEYS_URL`), which gives keys only with the token of the user they are asked for; the React client runs with the auth service's own route;
- the server in demo mode (`PROFITMAKER_DEMO=1`, clock frozen at `2026-12-18T12:00:00Z`), started with `--no-env-file`;
- the client under test, built like production (`vite build`, with the Vite of that client) with an empty env dir, so no `.env` file of the repo is read;
- a blocking proxy for the browser and the server: a request meant for the internet gets 403 and is logged;
- Camoufox headless at 1600×1000, `en-US`, UTC.

The demo provider answers every market and account request, so no exchange is
called and no exchange key is needed; orders are paper orders.

`bun run e2e -- agent` starts a local install instead: the server with
`PROFITMAKER_MODE=local`, a page token, SQLite in a home of its own and one paper
account (demo keys stay in the server's memory, the keychain is not opened), and
`e2e/lib/agentHost.ts`, a stand-in for
[profitmaker-agent](https://github.com/suenot/profitmaker-agent) with the same
API and a scripted agent in its terminal. No Claude Code or Codex runs. The
clock is real, as dock tokens and order proposals expire by it.

## Scenarios

| Scenario | Covers |
|---|---|
| `default` | The default dashboard of a new user. |
| `drag-snap` | Header drags: snap to a widget edge, snap to the area edge, clamp to the area. |
| `resize` | All eight resize handles on the Chart, then the minimum size. |
| `collapse` | Collapse two widgets, restore them from the bottom zone, maximize and restore one. |
| `rename` | Double-click rename: Enter saves, an empty title resets, Escape cancels, blur saves. A reload without the local copy of the dashboards then shows what the server kept. |
| `groups` | Group colors, then a full instrument for the Red group: titles hide, the order form opens. |
| `settings` | The settings drawer of every default widget that has one. |
| `context-menu` | The add-widget menu, its Diagnostics submenu, and the menu opened near the bottom-right corner. |
| `widgets` | Every widget type of the add menu on demo data. A widget that asks for an instrument gets the paper one. |
| `news` | Only with `--client web`: the News widget (feeds, links, paging, the feed kept after a reload) and the news marks on the chart in both engines, with their cards. |
| `signals` | Only with `--client web`: the Signals widget on the invented rules: its groups, the history of a rule, the rules without a signal. |
| `pick-instrument` | Only with `--client web`: a new user picks the instrument of Place Order, which has no group color, with the window maximized; the group menu opens over it too. |
| `stop-sign-in` | Only with `--client web`: a stop kept by the server where keys need the user's sign-in. The form says so before the stop is set, and until when it can fire after. |
| `agent` | Only with `bun run e2e -- agent`: Ctrl+\` opens the agent column, the agent reads what is on screen, one order proposal is confirmed and one rejected, the width and the session survive a reload, a closed column stays closed, an ended session starts again. |

A scenario the React client cannot run, such as `news` or `stop-sign-in`, is marked `@web_scenario` in `browser/run.py`. It runs by
default with `--client web`, checks what it does and leaves screenshots, and is not compared with the reference.

## Results

In `e2e/out/<client>/` (ignored by git):

- `browser.json`: per scenario, the steps with widget geometry and titles, failed checks, screenshots, console warnings and errors, page errors and blocked requests;
- `<scenario>/*.png` and `<scenario>/geometry.json`;
- `compare.json`, and `_diff/<scenario>/<shot>.png` for each differing shot: the shot dimmed to grey, differing pixels in red;
- `run.json`: the summary of the run.

A screenshot matches when at most 0.1% of its pixels differ; a pixel differs
when one of its channels differs by more than 16. Geometry must match exactly,
with one reading: z-index is compared as stacking order (each widget's rank
among the z values of its step, collapsed and maximized widgets included), so
a client may skip a new z-index when it raises a widget that is on top
already, while a change of which window covers which still fails.

## The SolidJS client against the React reference

- Content the SolidJS client has not ported yet carries `data-pm-pending`
  (widget bodies until Phase 4, the balance footer's corner). The run records
  those boxes per screenshot with the opaque windows and overlays stacked
  above them (not the see-through collapsed strip), and the comparison paints
  over what of each box is not covered by a window above it, in both the shot and the reference, so the windows around
  and over it are compared.
- `e2e/web-differences.json` lists the deliberate differences (each with a
  row in `docs/port-solid/parity.md` and a CHANGELOG line): the shots and
  geometry values named there are reported, not failed.
- Content that differs on purpose inside a shot carries
  `data-pm-differs="<id>"` (the chart canvas, drawn in the theme's colors:
  `chart-canvas`; the signed values of Futures Stats, in the price colors:
  `price-colors`; the canvas, toolbar and last line of Footprint, whose bars come
  from the server: `footprint-canvas`, `footprint-toolbar`, `footprint-footer`; an icon lucide 1.x
  redrew: `lucide-icon`; the AssetFeed key form, whose text says where the key is
  kept: `assetfeed-key`). Its box is painted over like a pending one, but only when
  `regions` in `e2e/web-differences.json` documents the id; an undocumented
  id is compared and named in the report.
- As of 3.36.0 the SolidJS client passes every scenario. In `widgets` the
  Chart, Order Book, Trades, Futures Stats, Footprint, Heatmap, AssetFeed
  Mentions, DOM Ladder, Scalper and Place Order are ported (Trades with a
  documented difference; the chart canvas, the signed values of Futures Stats,
  the footprint canvas, toolbar and last line and the DOM Ladder, Scalper and Place Order bodies as
  documented regions; the heatmap plot is live content, painted over as in
  React). The scenario picks an instrument for Place Order on both clients, as
  both show "No Trading Instrument Selected" without one. On the default dashboard the
  Balance body and the bottom-left corner (balance footer and version label)
  are documented regions as of 3.37.0, the Transaction History body as of
  3.39.0; the User Balances and User Trading Data bodies (widgets scenario) as
  of 3.40.0, the Deals body as of 3.41.0, the Leverages and Transfer bodies as
  of 3.43.0, the Data Provider Settings and Setup bodies as of 3.44.0, the Module Store and
  API & Agents bodies as of 3.45.0, the Order Book body as of 3.46.0.

## Updating the reference

When a change to the UI is intended, run `bun run e2e`, look at the diff
images, then run `bun run e2e:update` and commit `e2e/reference/` with the
change. Do not update the reference to make a difference you cannot explain go
away.

## Determinism

- `Date` is frozen at the demo clock, and `Math.random` is a generator seeded by the scenario name.
- Each scenario has its own user, so no scenario sees another one's dashboards.
- The cookie banner is accepted before the page loads.
- A screenshot is taken once three frames in a row, 350 ms apart, are identical: after the fonts load, with animations off and the mouse resting on an empty spot. A screenshot that still changes after 15 s fails its scenario.
- Content that changes by itself carries `data-pm-volatile` in the client and is painted magenta in every screenshot: `live` for live feeds (the heatmap canvas and its footer), `env` for values of the run (the server address in the Docs widget).

## Selectors

Scenarios find the terminal by `data-pm-*` attributes, never by text or CSS
classes. A client that runs these scenarios keeps them:

| Attribute | Element |
|---|---|
| `data-pm-workspace` | The area the widgets live in. |
| `data-pm-widget="<id>"`, `data-pm-widget-type="<type>"`, `data-pm-state="normal\|collapsed\|maximized"` | A widget frame. |
| `data-pm-part="header\|title\|title-input\|settings\|collapse\|maximize\|close\|body\|group-selector\|instrument"` | The parts of a widget. |
| `data-pm-resize="n\|s\|e\|w\|ne\|nw\|se\|sw"` | The resize handles. |
| `data-pm-collapsed-zone`, `data-pm-collapsed-chip` | The bottom zone of collapsed widgets and its chips. |
| `data-pm-widget-menu`, `data-pm-menu-item="<type>"`, `data-pm-menu-submenu="<name>"`, `data-pm-submenu="<name>"` | The add-widget menu and its submenus. |
| `data-pm-group-menu`, `data-pm-group="<name>"` | The group menu. |
| `data-pm-instrument-menu`, `data-pm-instrument-search`, `data-pm-instrument-row` | The instrument picker. |
| `data-pm-settings-drawer` | The settings drawer. |
| `data-pm-toggle-agent`, `data-pm-agent` | The header button of the agent column and the column. |
| `data-pm-agent-terminal`, `data-pm-agent-sees` | The column's terminal and the line that says what the agent sees. |
| `data-pm-proposal` | A card of an order an agent proposes. |
| `data-pm-volatile="live\|env"` | Masked in screenshots (see Determinism). |
| `data-pm-pending="port"` | Not ported yet in the SolidJS client: painted over in both images when compared. |
| `data-pm-differs="<id>"` | Differs from the React client on purpose: painted over in both images when `e2e/web-differences.json` documents the id under `regions`. |

## Expected noise

- Requests the proxy refuses on every run: `api.ipify.org` and `ifconfig.me` (the server looks up its public IP), `registry.npmjs.org` (the module store searches npm) and a bare `OPTIONS *`. A new host in that list is worth a look.
- The console warning `[module-loader] could not fetch installed modules`: the client asks for its installed modules before sign-in completes, and the server answers 401.
- Production builds drop `console.log`, `console.info` and `console.debug`, so only warnings and errors reach `browser.json`.

## Safety

No real exchange, account or key takes part in a run. The server reads no env
file, the demo provider serves all data, the proxy blocks the internet, and the
auth stub hands out throwaway tokens that the run removes from what it logs.
