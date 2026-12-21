# Drive the terminal with an AI agent

Profitmaker has one list of commands (create a dashboard, add a widget, read a
ticker, install a module) and exposes it three ways: REST, the `profitmaker`
CLI and an MCP server. An agent such as Claude Code connects over MCP and gets
one tool per command ([the list](mcp.md#tool-reference)). Whatever it changes shows up live in the open browser.

## 1. Run a server

Use your own install ([Self-host](getting-started.md) or [Docker](docker.md))
with `API_TOKEN` set. Open the terminal in a browser and keep the tab open:
the `ui_*` tools act on that open tab.

## 2. Connect the agent

In the profitmaker repo, add a `.mcp.json`:

```json
{
  "mcpServers": {
    "profitmaker": {
      "command": "bun",
      "args": ["packages/mcp/src/bin.ts"],
      "env": {
        "PROFITMAKER_URL": "http://localhost:3001",
        "PROFITMAKER_TOKEN": "your API_TOKEN here"
      }
    }
  }
}
```

Start Claude Code in that folder. Ask it to list the Profitmaker tools to
check the connection.

The token gives the agent full access to the bootstrap user. Keep `.mcp.json`
out of git if the token is real.

### Or connect by URL (remote MCP, 3.59.0)

The server itself serves MCP over Streamable HTTP at `/mcp`, so an agent on
another machine, or one without the repo, connects by URL. It takes the same
Bearer token as the HTTP API: the API token, or a MarketMaker sign-in token on
the hosted server.

```bash
claude mcp add --transport http profitmaker https://profitmaker-api.marketmaker.cc/mcp \
  --header "Authorization: Bearer <token>"
# a local install: http://127.0.0.1:8770/mcp with its API_TOKEN from state/env
```

The tools are the same as over stdio: one per catalog command, none that
trades or touches exchange keys. An agent proposes orders (`orders_propose`)
and the owner confirms them in the terminal.

### Or let the terminal run the agent (local install)

On a [local install](../deploy/local/README.md) the
[agent host](https://github.com/suenot/profitmaker-agent) starts your own Claude
Code or Codex next to the terminal and connects it for you: no `.mcp.json`, no
token to paste. Each session gets its own token, which you limit to reading or
let change the terminal and propose orders. It never trades.

The robot button in the header, or Ctrl+`, opens the agent in a column at the
right edge. The line under its terminal says what the agent sees: the widget in
front, its market, the timeframe and the dates on the chart, so "this one" means
what you look at. An order it proposes waits above the terminal until you
confirm or reject it. The agent settings in the column's header choose the
agents, what a session may do and for how long. Closing the column or reloading
the page does not end the session.

## 3. Ask for a layout

Plain words are enough:

> Make a dashboard called "Majors". Put a chart and an order book for BTC/USDT
> on bybit spot in one group on the left, and the same for ETH/USDT on the
> right.

The agent calls `dashboards_create`, `groups_create` and `widgets_add`, and
you watch the widgets appear. Then:

> Switch the left group to SOL/USDT and set its chart to 5-minute candles.

That is `groups_set_context` and `ui_set_widget_settings`. "This chart" means the widget in front: the agent asks `ui_get_focus`, which also tells the dates the chart shows.

> Buy 0.01 BTC at 88,000 if you think the breakout holds.

The agent calls `orders_propose` with its reason. The terminal shows the order on a card with Confirm and Reject. Nothing is placed until you press Confirm, and a card nobody answers lapses after 10 minutes.

## 4. Let it read the market

Tools such as `market_ticker` and the order book and candle reads let
the agent answer questions from live data: "which of these five pairs has the
widest spread on bybit right now?"

## 5. Let it extend the terminal

The agent can also write code. Point it at
[Write your first module](guide-first-module.md) and ask for a widget, for
example "a widget that shows funding rate for the group's pair". It scaffolds a
module, writes the backend route and the widget, builds it, and you load it
with `PROFITMAKER_DEV_MODULES`.

## Without MCP

The same commands as shell commands, for scripts and cron jobs:

```bash
export PROFITMAKER_URL=http://localhost:3001 PROFITMAKER_TOKEN=...
bun packages/cli/src/bin.ts dashboards list
bun packages/cli/src/bin.ts widgets add --dashboard-id <id> --type orderbook \
  --position '{"x":40,"y":80,"width":360,"height":420}'
```

And as plain HTTP: every command is a REST route, see [Server API](server-api.md).

## Limits today

- `ui_*` tools need a browser tab open on the same server and user. Without
  one they return `503 No UI client connected`.
- An agent cannot place orders itself. It proposes one with `orders_propose`, and you confirm or reject it in the terminal.
- Some module-widget settings can be read but not fully set.

The full list is in [Known issues](known-issues.md) and
[Remote control](remote-control.md).

## Try it

Ask your agent: "Create a dashboard with one chart per top-3 pair by 24h
volume on bybit spot." Check that the three charts appear in the browser
without a reload.
