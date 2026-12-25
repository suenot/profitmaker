# E2E: browser scenarios and reference screenshots

Browser tests of the web client on demo data. Each scenario drives the
terminal in Camoufox (headless Firefox), checks widget geometry and titles
step by step and takes screenshots. A run is compared with `e2e/reference/`,
which holds the screenshots and geometry of the last accepted version, so a
change nobody meant to make shows up as a difference.

The suite runs locally, not in CI: it needs PostgreSQL binaries and a browser
download.

## Commands

| Command | What it does |
|---|---|
| `bun run e2e -- setup` | Creates `e2e/.venv` with Camoucat (`e2e/requirements.txt`) and downloads its browser. Needs the internet once. |
| `bun run e2e` | Runs every scenario and compares the run with `e2e/reference/`. |
| `bun run e2e:update` | Runs every scenario and writes the run as the new reference. |
| `bun run e2e -- serve` | Starts the stack and keeps it up for 30 minutes (`--for <seconds>`), to write scenarios against. |
| `bun run e2e -- agent` | Runs the `agent` scenario on a local install, with a stand-in for the agent host. Nothing is compared: it checks what the column does and leaves screenshots in `e2e/out/agent/`. |
| `bun run e2e -- perf` | Drags a window, resizes one and drags over a busy Order Book. Prints the frame times and fails when a gesture writes to the DOM outside its own window, or a drag writes into the content of that window (`e2e/out/perf.json`, see `docs/port-solid/perf.md`). |

Flags: `--only a,b` runs the named scenarios, `--sqlite` stores the run in a SQLite file instead of Postgres, `--keep` keeps the temp dir.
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
- an auth stub that signs each scenario in as its own user (cookie `pm_e2e_user`) with one paper account, and keeps the accounts a user adds, edits, shares (with `e2e+<name>@example.test`) and removes until the run ends. It is the separate key service too (`EXCHANGE_KEYS_URL`), which gives keys only with the token of the user they are asked for or with a standing grant of theirs;
- the server in demo mode (`PROFITMAKER_DEMO=1`, clock frozen at `2026-12-18T12:00:00Z`), started with `--no-env-file`;
- the web client, built like production (`vite build`) with an empty env dir, so no `.env` file of the repo is read;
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
| `news` | The News widget (feeds, links, paging, the feed kept after a reload) and the news marks on the chart in both engines, with their cards. |
| `signals` | The Signals widget on the invented rules: its groups, the history of a rule, the rules without a signal. |
| `pick-instrument` | A new user picks the instrument of Place Order, which has no group color, with the window maximized; the group menu opens over it too. |
| `assetfeed` | The AssetFeed key goes to the server: the widget works after a reload, and the browser keeps nothing. |
| `stop-sign-in` | A stop kept by the server where keys need the user's sign-in. The form says so before the stop is set, and until when it can fire after. Then a stop that may fire for 30 days without the sign-in. |
| `timed-distance` | A stop loss whose distance changes with time: the steps are set in the form, the kept order names them, a step fires the stop on a price that stands still, and the steps are still there after a reload. |
| `order-leverage` | A KuCoin paper account, where each order carries its leverage: a wrong one is refused in the form, the right one goes with the order, stays after a reload and is the same in the DOM Ladder and the Scalper. |
| `agent` | Only with `bun run e2e -- agent`: Ctrl+\` opens the agent column, the agent reads what is on screen, one order proposal is confirmed and one rejected, the width and the session survive a reload, a closed column stays closed, an ended session starts again. |

`news`, `signals`, `pick-instrument`, `assetfeed`, `stop-sign-in`,
`timed-distance` and `order-leverage` are marked `@checked_scenario` in `browser/run.py`: they check what they do and leave
screenshots to look at, and are not compared with the reference. Every other
scenario is.

## Results

In `e2e/out/run/` (ignored by git):

- `browser.json`: per scenario, the steps with widget geometry and titles, failed checks, screenshots, console warnings and errors, page errors and blocked requests;
- `<scenario>/*.png` and `<scenario>/geometry.json`;
- `compare.json`, and `_diff/<scenario>/<shot>.png` for each differing shot: the shot dimmed to grey, differing pixels in red;
- `run.json`: the summary of the run.

A screenshot matches when at most 0.1% of its pixels differ; a pixel differs
when one of its channels differs by more than 16. Geometry must match exactly,
with one reading: z-index is compared as stacking order (each widget's rank
among the z values of its step, collapsed and maximized widgets included), so
raising a widget that is on top already may skip a new z-index, while a change
of which window covers which still fails.

## Updating the reference

When a change to the UI is intended, run `bun run e2e`, look at the diff
images, then run `bun run e2e:update` and commit `e2e/reference/` with the
change. Do not update the reference to make a difference you cannot explain go
away.

## Determinism

- `Date` is frozen at the demo clock, and `Math.random` is a generator seeded by the scenario name.
- Each scenario has its own user, so no scenario sees another one's dashboards.
- The cookie banner is accepted before the page loads.
- A scenario starts once every chart on the page has drawn its candles.
- A screenshot is taken once three frames in a row, 350 ms apart, are identical: after the fonts load, with animations off and the mouse resting on an empty spot. A screenshot that still changes after 15 s fails its scenario.
- Content that changes by itself carries `data-pm-volatile` in the client and is painted magenta in every screenshot: `live` for live feeds (the heatmap canvas and its footer), `env` for values of the run or the release (the server address in the Docs widget, the address and versions in Data Provider Setup, the versions in the bottom bar, which also get one width for every release).

## Selectors

Scenarios find the terminal by `data-pm-*` attributes, never by text or CSS
classes. A change to the client keeps them:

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
| `data-pm-chart`, `data-pm-chart-engine="<engine>"`, `data-pm-part="chart-cover"` | The chart, its engine and what covers it while it has nothing to draw. |
| `data-pm-volatile="live\|env"` | Masked in screenshots (see Determinism). |

## Expected noise

- Requests the proxy refuses on every run: `api.ipify.org` and `ifconfig.me` (the server looks up its public IP), `registry.npmjs.org` (the module store searches npm) and a bare `OPTIONS *`. A new host in that list is worth a look.
- Two console lines per scenario: `[persist] moved the state of the old client to IndexedDB` (a scenario starts from the `localStorage` of a version before 4.0) and `[bus] imported the local workspace into an empty server`. A warning or an error in `browser.json` is worth a look.

## Safety

No real exchange, account or key takes part in a run. The server reads no env
file, the demo provider serves all data, the proxy blocks the internet, and the
auth stub hands out throwaway tokens that the run removes from what it logs.