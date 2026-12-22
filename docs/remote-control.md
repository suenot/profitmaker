# Remote control: drive the terminal from outside

An AI agent, a script or `curl` can build and operate a workspace while you watch it. Every action is a command of one catalog, and each change reaches the open pages at once. Three ways to run a command:

| You are | Use |
|---|---|
| An AI agent (Claude Code, Codex, any MCP client) | the MCP tools: [mcp.md](mcp.md) |
| In a shell | the `profitmaker` CLI: [cli.md](cli.md) |
| Writing a program | `POST /api/v2/commands/:name` or the stream: [api-v2.md](api-v2.md#commands) |

All three call the same commands with the same inputs.

## How it works

```text
  agent, CLI or program            server (:3001)                         open pages

  widgets.move              ->     saves to the database
                                   state:changed on the stream     ->     the window moves
                            <-     the saved widget

  dashboards.setActive      ->     ui:command on the stream        ->     the tab switches
                            <-     ok                              <-     ui:result
```

- **State** (target `server`): dashboards, widgets, groups and settings live in the database. The server saves the change, answers with the new item and tells every open page. No page has to be open.
- **The live page** (target `ui`): which tab is active, which window is in front, what the user looks at. The server passes the command to the open pages of the user and answers with what the first of them says. With no open page the answer is `NO_UI_CLIENT` (503); when no page answers within 5 seconds it is `TIMEOUT`.

## Sign in

Send a token as `Authorization: Bearer …`. For a script on your own server that is its `API_TOKEN`, which works as one local user (`default@local`). To see the changes in a browser, the page has to be signed in as the same user.

```bash
export PROFITMAKER_URL=http://localhost:3001
export PROFITMAKER_TOKEN=...        # the server's API_TOKEN

curl -s -X POST "$PROFITMAKER_URL/api/v2/commands/dashboards.list" \
  -H "Authorization: Bearer $PROFITMAKER_TOKEN" -H "Content-Type: application/json" -d '{}'
```

Other tokens and what they may do: [security.md](security.md).

## Commands for the workspace

| To | Command |
|---|---|
| Create, rename or delete a dashboard | `dashboards.create`, `dashboards.update`, `dashboards.delete` |
| See which widgets exist | `widgets.listTypes` |
| Add, rename, copy or remove a widget | `widgets.add`, `widgets.rename`, `widgets.duplicate`, `widgets.remove` |
| Move and resize windows | `widgets.move`, `widgets.resize`, `widgets.setFrames` (many at once) |
| Create a group and put widgets in it | `groups.create`, `groups.assignWidget` |
| Point a group at another pair | `groups.setContext` |
| Switch the tab | `dashboards.setActive` (page) |
| Raise, collapse or expand a window | `ui.bringWidgetToFront`, `ui.collapseWidget`, `ui.expandWidget` (page) |
| Change a widget's settings | `ui.setWidgetSettings` (page) |
| Read what the user sees | `ui.getState`, `ui.getFocus` (page) |

"(page)" marks the commands that need an open page. `GET /api/v2/commands` lists the whole catalog with the input and output schema of each command.

### One change moves the whole group

Widgets take their exchange, market and pair from their group. Change the group and every widget in it follows: the chart, the order book and the trades close the old subscriptions and open new ones.

```bash
profitmaker groups set-context --group-id "$GROUP" --trading-pair ETH/USDT
```

## Listen to changes

Open the stream, sign in, and read `state:changed`:

```js
const ws = new WebSocket('ws://localhost:3001/api/v2/stream');
ws.onopen = () => ws.send(JSON.stringify({ op: 'auth', token: process.env.PROFITMAKER_TOKEN }));
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.op === 'state:changed') console.log(msg.event.rev, msg.event.domain, msg.event.action, msg.event.id);
};
```

Events come after the save and carry the whole item. `rev` grows with each change of the user. To skip the echo of your own changes, send an `X-Client-Id` header over HTTP: it comes back as `origin`. The rules for `rev` after a reconnect are in [api-v2.md](api-v2.md#stream).

## Try it

`scripts/stage3-scenario.ts` builds a scalping dashboard through the CLI and checks each step. Open the terminal on the same server and watch:

```bash
PROFITMAKER_URL=http://localhost:3001 PROFITMAKER_TOKEN=... bun scripts/stage3-scenario.ts
#   --keep   leave the dashboard and the group in place
```

## What it does not do

- **Place orders.** An `API_TOKEN` or an agent token cannot trade. An agent proposes an order with `orders.propose`; you confirm it in the page.
- **Queue changes while the server is away.** A page without its server keeps working on its own copy. When the server is back, the server's state wins.
