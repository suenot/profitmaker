![Profitmaker Story](public/images/generated/comic-strip-profitmaker.png)

# Profitmaker v4 -- Open Source Crypto Trading Terminal

[![License](https://img.shields.io/badge/license-MIT%20with%20Commons%20Clause-blue.svg)](./LICENSE)
[![SolidJS 2](https://img.shields.io/badge/SolidJS-2-2c4f7c.svg?logo=solid&logoColor=white)](https://www.solidjs.com)
[![Discord](https://img.shields.io/discord/430374279343898624.svg?color=4D64BA&label=discord)](https://discord.gg/2PtuMAg)

Modular, widget-based trading terminal with support for **100+ crypto exchanges** via [CCXT](https://github.com/ccxt/ccxt). Every dashboard, widget, group and setting is kept per user on the server, in PostgreSQL or SQLite, and every action is a command of one HTTP and WebSocket API.

**[Launch Terminal](https://terminal.marketmaker.cc)** | **[Docs](https://www.profitmaker.cc/docs/)** | **[Discord](https://discord.gg/2PtuMAg)** | **[Telegram](https://t.me/suenot)**

> The hosted terminal runs at **[terminal.marketmaker.cc](https://terminal.marketmaker.cc)** (single sign-on via `auth.marketmaker.cc`). Self-host it anywhere with the steps below.

**Version 4 runs on SolidJS 2.** The React client, API v1 and Socket.IO are gone: one client, one API (`/api/v2`). Coming from 3.x, you have nothing to do in the browser: dashboards, settings and sign-ins stay. A script moves to API v2 and a module to SDK 3, see [what 4.0 removed](CHANGELOG.md#400---2026-12-22).

---

## API-First Architecture

Profitmaker is an **API-managed project**. Everything the terminal does is exposed through one HTTP and WebSocket API (`/api/v2`), with a published contract. This enables:

- **LLM Integration** -- AI agents (Claude Code, etc.) can manage the entire platform via API: register users, create dashboards, arrange widgets, read the market and accounts, and propose orders that the owner confirms in the terminal
- **Headless Mode** -- run the backend without the browser UI for automated trading, data collection, or bot integration
- **Your agent next to the charts** -- on a [local install](deploy/local/README.md), your own Claude Code or Codex runs in a column of the terminal, sees what you look at and proposes orders you confirm
- **Multi-Client** -- the same API serves the web terminal, the CLI, MCP agents and your own programs
- **Per-User Persistence** -- every user gets their own dashboards, widgets, groups, exchange accounts, and settings stored on the server

```bash
# Register a user and get a session token (the server needs ALLOW_REGISTRATION=true)
curl -s -X POST http://localhost:3001/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"trader@example.com","password":"secret123","name":"Trader"}'

# Use the token to create a dashboard: it appears at once in every open page
curl -s -X POST http://localhost:3001/api/v2/commands/dashboards.create \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"title":"My Dashboard"}'
```

See [docs/api-v2.md](docs/api-v2.md) for the API, [docs/server-api.md](docs/server-api.md)
for sign-in, health and modules, and [docs/remote-control.md](docs/remote-control.md)
for **driving a live terminal from the backend**: a command changes the state in
every open page in real time, and UI commands (switch tab, focus widget, read
what is on screen) run in the page itself.

AI agents drive the terminal over **MCP**, and humans/scripts over a
**`profitmaker` CLI** — both on one shared command catalog (66 MCP tools; trade commands stay in the terminal, an agent proposes an order with `orders_propose` and the owner confirms it). The server keeps and fires take profit, stop loss, trailing stop and trigger orders itself, with a distance that can change with time after the entry ([conditional orders](docs/conditional-orders.md)). See
[docs/mcp.md](docs/mcp.md) and [docs/cli.md](docs/cli.md).

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| UI Framework | SolidJS 2, TypeScript |
| Build | Vite 8 + @solidjs/vite-plugin |
| Components | Kobalte, Tailwind CSS 4, lucide icons; themes from themes.marketmaker.cc |
| State | Documents in IndexedDB (workspace, groups, settings), synced through API v2 commands and the v2 stream |
| Data Fetching | DataClient: one shared subscription per market key over the v2 stream (WebSocket), REST polling as fallback; account data over REST, own orders over the stream where the server has it |
| Charts | Night Vision or TradingView Lightweight Charts (OHLCV), SVG (depth, donut) |
| Exchange API | CCXT 4.5 (100+ exchanges, REST + WebSocket) |
| Backend | **Bun + Elysia**: API v2 over HTTP and one WebSocket stream (`/api/v2/stream`) on the same port |
| Database | **PostgreSQL** or **SQLite** (local install) via Drizzle ORM |
| Auth | Local sessions (bcrypt) **or** ecosystem SSO via `auth.marketmaker.cc` (RS256 JWT, verified through public JWKS) |
| Exchange keys | Kept on the server's side, never in the browser. **MarketMaker account:** the `auth.marketmaker.cc` vault (AES-256-GCM). **Self-host:** your server's database (AES-256-GCM) or its settings. **Local install:** the OS keychain, or your KeyBook vault, which asks you before it gives a key ([key sources](docs/key-sources.md)) |
| Testing | Vitest + JSDOM; E2E in headless Camoufox against reference screenshots (`e2e/`) |
| Monorepo | Bun workspaces |

## Features

### Widget System
- **Drag & drop** positioning with snap-to-grid alignment
- **Resize** from all 8 directions (edges + corners)
- **Maximize, minimize, collapse** -- collapsed widgets dock to bottom bar
- **Multiple dashboards** with tab navigation, create/duplicate/rename/delete
- **Right-click context menu** to add new widgets
- **Per-widget settings** stored per user on the server
- **Editable titles** -- double-click any widget header
- **Phones** -- below 768px wide one widget fills the screen and a bottom bar switches between widgets

### Open a Pair from a Link

Share or bookmark a market-data view with query parameters:

```
/?pair=ETH/BTC&exchanges=binance,kucoin
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `pair` | yes | Trading pair as `BASE/QUOTE` (also accepted URL-encoded, e.g. `ETH%2FBTC`; with `market=futures` a plain `BTC/USDT` opens the perpetual `BTC/USDT:USDT`, and a full contract symbol works too) |
| `exchanges` | yes | 1 to 6 comma-separated exchange ids (duplicates are dropped) |
| `market` | no | Market type as groups store it: `spot` (default), `margin`, or `futures` |

Opening the link waits for sign-in and workspace sync where needed, validates the requested exchanges and pair against public market data, creates a new dashboard named after the pair with one group, a chart, and an order book per exchange arranged to fit the window, then removes the query string and writes `#dashboard/<id>` so reloading does not create a second dashboard. Unknown exchanges or missing pairs report a message naming them while the remaining exchanges still open; bad input creates nothing. To build such a link from an existing tab, right-click the dashboard tab and choose **Copy link**.

Links only open public market data: they cannot choose an account, fill an order form, or send an order. Unknown parameters are ignored, and existing dashboards are never modified or removed.

### Trading Widgets

| Widget | Description |
|--------|-------------|
| **Chart** | OHLCV candlestick (Night Vision or TradingView Lightweight Charts), indicators, news and signal marks, infinite scroll |
| **Order Book** | Real-time bid/ask depth, spread display |
| **Trades** | Live trade feed with filtering, aggregated mode |
| **Order Form** | Market, limit, stop-loss, take-profit, trailing stop, iceberg; live ticker + real balance |
| **Portfolio** | Cross-account allocation — total value, per-asset breakdown, allocation donut (USD-valued) |
| **User Balances** | Detailed balances across all accounts with pie-chart breakdown |
| **User Trading Data** | My trades, open orders, positions (futures) |
| **Transaction History** | Deposits / withdrawals / transfers / fees from the exchange ledger |
| **Deals** | Deal tracking with entry/exit analysis, built from real trade history |

### Data Provider System
- **CCXT Server** -- all market data and trading go through the server (WebSocket via CCXT Pro); the browser has no CCXT and calls no exchange
- **Pluggable server registry** -- the built-in `ccxt` provider plus module-supplied providers (incl. native napi bindings); priority-based resolution, a request can name its `provider`
- **Remote providers** -- another server that answers contract v1, or live trades, order books and candles from [Stream](docs/api-v2.md#stream); the server fails over between providers, and Data Provider Settings can pin one
- **Automatic fallback** -- WebSocket to REST when an exchange lacks Pro support
- **Subscription deduplication** -- one connection per data stream, shared across widgets
- **Authenticated calls** -- balances, trades, orders, positions and the ledger name an `account_id`; the server attaches its keys before calling the exchange
- **KuCoin Broker Pro** (hosted only) -- KuCoin trades routed through the hosted terminal are attributed to the MarketMaker broker for rebate; self-host installs are unaffected (no-op unless broker env vars are set)

### Security & Accounts
- **Authentication** -- email and password on your own server (bcrypt, 30-day sessions), **or** ecosystem **single sign-on** via `auth.marketmaker.cc` (RS256 JWT verified through the public JWKS — no shared secret in this repo).
- **Central accounts (SSO mode)** -- exchange API keys live **server-side** in the `auth.marketmaker.cc` vault (AES-256-GCM). The terminal names the account and sends the user's JWT; the backend fetches decrypted keys server-to-server, for reading or for trading. **The browser never holds secrets.**
- **Multiple simultaneous logins** -- hold several ecosystem identities at once and quick-switch the active one.
- **Per-account access levels** -- accounts can be shared read-only; trade operations on a read-grant are rejected server-side (403).
- **Self-host mode** -- accounts with an email and a password that exist only on your server, and a choice of where it keeps exchange keys: its database, encrypted with your master key, or a file next to it. The log tells who used which account and for what. How to set it up: [key sources](docs/key-sources.md).
- **Dual server auth** -- `API_TOKEN` for server-to-server + the user's JWT/session for browser calls (every `/api/*` requires a bearer token).

## Run it on your Mac

One command installs the terminal for one person on this machine. The server and the page listen on 127.0.0.1 only, the data is SQLite in `~/.profitmaker`, and launchd starts it with macOS:

```bash
bash deploy/local/install.sh      # then open http://127.0.0.1:8770
```

The page takes its token from the local server by itself. `profitmaker doctor` checks the install. See [deploy/local/README.md](deploy/local/README.md).

## Quick Start

### Prerequisites
- [Bun](https://bun.sh/) 1.4.5+ (type checks use `bun check`)
- [PostgreSQL](https://www.postgresql.org/) 15+

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | -- | Postgres (`postgres://...`, hosted and self-hosted servers) or a SQLite file (`file:<path>`). Unset: `PROFITMAKER_MODE=local` uses SQLite at `$PROFITMAKER_HOME/data/profitmaker.sqlite`; any other mode stops the start. |
| `PORT` | `3001` | API server port |
| `API_TOKEN` | -- | Access token for scripts, agents and a first look at the terminal. Empty: only signed-in users get in |
| `KEYS_MASTER_KEY` | -- | `openssl rand -hex 32`. Lets users keep exchange accounts in the server's database, encrypted |
| `ALLOW_REGISTRATION` | off | `true` lets people create accounts on this server. Open it to create yours, then close it |

### Install & Run

```bash
# Clone
git clone https://github.com/suenot/profitmaker.git
cd profitmaker

# Install dependencies
bun install

# Set up database
export DATABASE_URL="postgresql://user:password@localhost:5432/profitmaker"
cd packages/server && bun db:push && cd ../..

# Start the API server (port 3001)
bun server:dev

# Start the frontend (port 5173)
bun dev
```

Open http://localhost:5173. Sign in, or enter the server's `API_TOKEN`, and a default dashboard opens.

### Scripts

| Command | Description |
|---------|-------------|
| `bun dev` | Start the web client (Vite, port 5173) |
| `bun run build` | Production build of the web client (`packages/web/dist`, what Vercel serves) |
| `bun server` | Start Elysia API server (port 3001) |
| `bun server:dev` | Start API server with auto-reload |
| `bun run test` | Run the tests of every package |
| `bun lint` | Lint (oxlint) |
| `bun run typecheck` | Type checks of every package |
| `bun run e2e` | Browser scenarios against the reference screenshots ([e2e](e2e/README.md)) |
| `bun db:push` | Push schema to PostgreSQL (in packages/server) |
| `bun db:generate` | Generate migration files |
| `bun db:studio` | Open Drizzle Studio (database GUI) |

## Architecture

### Monorepo Structure

```
profitmaker/
├── packages/
│   ├── web/                # @profitmaker/web -- the terminal (SolidJS 2)
│   │   └── src/
│   │       ├── shell/        # Top bar, work area, menus, status bar
│   │       ├── windows/      # Widget windows: drag, resize, collapse
│   │       ├── widgets/      # Widget bodies and their settings
│   │       ├── data/         # Market and account data over the v2 stream
│   │       └── state/, sync/ # Documents in IndexedDB, live sync with the server
│   ├── server/             # @profitmaker/server -- Elysia API
│   │   └── src/
│   │       ├── commands/     # The command catalog: state, accounts, orders, UI
│   │       ├── market/       # Queries, the stream, provider registry
│   │       ├── providers/    # ccxt, demo and remote providers
│   │       ├── keys/         # Where exchange keys are kept
│   │       ├── modules/      # Install, load and proxy modules
│   │       ├── routes/       # auth, v2, runtime, modules, agent, health
│   │       └── db/schema/    # Drizzle ORM
│   ├── types/              # @profitmaker/types -- the API contract (zod, JSON Schema)
│   ├── wm-core/            # @profitmaker/wm-core -- window rules (snapping, resize, z-order)
│   ├── mcp/                # @profitmaker/mcp -- MCP server for agents
│   ├── cli/                # profitmaker -- the command line
│   ├── demo-exchange/      # The invented exchange of demo mode
│   ├── contract-tests/     # Black-box tests of the API, for any server that speaks it
│   └── sdk/                # @profitmaker/module-sdk -- module SDK
├── server-rs/              # The same API in Rust, in progress
├── modules/                # Modules kept in this repository
├── templates/              # Module template
├── e2e/                    # Browser scenarios and reference screenshots
└── deploy/                 # Local install and container files
```

### Database Schema

```
users
├── sessions              (sign-ins of accounts kept on this server, 30 days)
├── dashboards
│   └── widgets           (position, config, per dashboard)
├── groups                (instrument linking)
├── user_settings         (key-value: appearance, active dashboard, ...)
├── exchange_credentials  (exchange accounts kept here, keys encrypted)
├── user_secrets          (other keys a user gave the server, encrypted)
└── conditional_orders    (stop, take-profit and trailing orders the server watches)
```

PostgreSQL and SQLite have the same tables.

### Data Flow

```
Page                              Server                         Exchange
  │                                 │                               │
  ├── GET /api/runtime ────────────>│  mode, version, contract      │
  ├── stream: auth {token} ────────>│                               │
  │<── authenticated ───────────────│                               │
  ├── command dashboards.list ─────>│── database                    │
  │                                 │                               │
  ├── command widgets.setFrames ───>│── database                    │
  │   (saved in the page first)     │                               │
  │<── state:changed ───────────────│  to every open page           │
  │                                 │                               │
  ├── stream: subscribe {topic} ───>│── one source per topic ──────>│
  │<── snapshot, deltas ────────────│<── market data ───────────────│
  │                                 │                               │
  ├── command orders.place ────────>│── keys from the key source ──>│
  │<── result ──────────────────────│<── answer ────────────────────│
```

### API Endpoints

| Group | Endpoints | Description |
|-------|-----------|-------------|
| **Commands** | `GET /api/v2/commands` `POST /api/v2/commands/:name` | Every action by name: dashboards, widgets, groups, settings, accounts, orders, modules, the open page |
| **Market data** | `GET /api/v2/market/*` | Exchanges, symbols, ticker, order book, trades, candles, footprint, futures stats |
| **Accounts** | `GET /api/v2/account/*` | Balances, orders, positions, own trades, ledger, leverage |
| **Stream** | `WS /api/v2/stream` | Live market data, state changes, commands |
| **Providers** | `GET /api/v2/providers` | Data providers of this server and what they serve |
| **Sign-in** | `POST /api/auth/register, login, logout` `GET /api/auth/me` | Accounts kept on this server |
| **Modules** | `/api/modules/*` `/modules/:id/*` | Install modules, load them into the page, call a module's own backend |
| **Runtime** | `GET /api/runtime` `GET /health` | Mode, versions and health (no sign-in) |

The contract is published as JSON Schema in [docs/contracts/v1](docs/contracts/v1). See [docs/api-v2.md](docs/api-v2.md) for the queries, the stream and the commands.

Own orders and positions are read again every 2 seconds while a widget shows them, and at once after an own order.

## Supported Exchanges

100+ exchanges via CCXT including: Binance, Bybit, OKX, Coinbase, Kraken, Bitfinex, Gate.io, KuCoin, MEXC, Huobi, Bitget, and many more.

## Trading sandbox

Try order entry with virtual money on [sandbox.marketmaker.cc](https://sandbox.marketmaker.cc). Add a Binance, Bybit or OKX account and paste the sandbox API key (`mk_live_…`) as the key, as the secret and, for OKX, as the passphrase. No other setting: no exchange issues such a key, so every signed request and private stream of that account goes to the sandbox, and on any other exchange the key is refused. Public market data stays that of the real exchange.

## Related Projects

- **[profitmaker.cc](https://profitmaker.cc/)** -- the open source crypto trading terminal and modular server in this repository
- **[MarketMaker.cc](https://marketmaker.cc/)** -- the home of our quantitative research team, where we work on several projects, including Profitmaker

## Team

- **Eugen Soloviov** -- maintainer -- [GitHub](https://github.com/suenot) | [Telegram](https://t.me/suenot)

## StarMapper

<a href="https://starmapper.bruniaux.com/suenot/profitmaker?utm_source=map-embed&utm_medium=readme&utm_campaign=stargazer-map">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://starmapper.bruniaux.com/api/map-image/suenot/profitmaker?theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://starmapper.bruniaux.com/api/map-image/suenot/profitmaker?theme=light" />
    <img alt="StarMapper" src="https://starmapper.bruniaux.com/api/map-image/suenot/profitmaker" />
  </picture>
</a>

## Star History

<a href="https://star-history.dera.page/#suenot/profitmaker&type=date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://star-history.dera.page/svg?repos=suenot/profitmaker&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://star-history.dera.page/svg?repos=suenot/profitmaker&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://star-history.dera.page/svg?repos=suenot/profitmaker&type=date&legend=top-left" />
 </picture>
</a>

## License

MIT License with Commons Clause.

**Allowed**: use for any purpose, modify, distribute, create products built with Profitmaker.

**Not allowed**: sell Profitmaker itself, offer it as a hosted service, create competing products based on it.

See [LICENSE](./LICENSE) for full text. For commercial licensing -- [Telegram](https://t.me/suenot) or [email](mailto:suenot@gmail.com).

---

[![MarketMaker.cc](public/images/generated/banner-marketmaker.png)](https://marketmaker.cc/)

**[MarketMaker.cc](https://marketmaker.cc/)** is the home of our quantitative research team. We work on several projects there, including the open source Profitmaker terminal.