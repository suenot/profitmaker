# Configuration

Everything is set through environment variables. Bun loads
`packages/server/.env` when the server starts through the repo scripts; `packages/server/.env.example` lists the
same variables with comments.

## Server

| Variable | Default | What it does |
|---|---|---|
| `DATABASE_URL` | none | Postgres (`postgres://...`, hosted and self-hosted servers) or a SQLite file (`file:<path>`). Unset: `PROFITMAKER_MODE=local` uses SQLite at `$PROFITMAKER_HOME/data/profitmaker.sqlite`; any other mode stops the start. |
| `PROFITMAKER_HOME` | `~/.profitmaker` | Where the local install keeps the owner's data; the SQLite file lives in its `data/` folder. |
| `PORT` | `3001` | The port for the terminal, the API, the live stream and MCP. |
| `LISTEN_HOST` | every interface | Address the server listens on. Set `127.0.0.1` to keep the server off the network, for example behind a reverse proxy on the same host. |
| `API_TOKEN` | empty (off) | Static bearer token for scripts, agents and a self-hosted browser. It maps to the bootstrap user. Empty means token access is off, not that some default works. |
| `ALLOWED_ORIGINS` | localhost dev origins | Comma-separated browser origins allowed to call the API from another origin and to open the live stream. The stream checks it on the same origin too. Set it to your terminal's public origin in production. Scripts, the CLI and MCP send no `Origin` and are not affected. |
| `ALLOW_REGISTRATION` | off | Set to `true` to let people create accounts on this server with an email and a password, in the terminal or at `POST /api/auth/register`. Every such account has full access, so on a server the internet can reach open it only to create yours. |
| `STATIC_DIR` | `packages/web/dist` | Built client that the server serves next to the API. |
| `MODULES_DIR` | `packages/server/.modules` | Where installed modules and `modules.json` live. |
| `MODULES_ADMIN_TOKEN` | empty | Operator token for installing, updating and removing modules. The browser sends it from the **Operator token** field in the Module Store. With no token and no SSO admin, module management answers 503. |
| `PROFITMAKER_HOST_IDLE_SECONDS` | `120` | Rust server only: how long a Bun process, of the modules or of ccxt, stays without work before it stops. |
| `PROFITMAKER_MODULES_ENV` | empty | Rust server only: comma-separated names of variables that modules get although the server keeps them to itself, for example `AUTH_INTERNAL_SECRET`. See [Modules in the Rust server](modules.md#in-the-rust-server). |
| `PROFITMAKER_HOST_ENTRY` | `packages/server/src/host.ts` | Rust server only: the program that runs the modules and ccxt, started with `bun`. A relative path counts from the folder the server starts in. |
| `PROFITMAKER_DEV_MODULES` | empty | Absolute path to a module folder to load live in dev mode. See [Write your first module](guide-first-module.md). |
| `PROFITMAKER_DEMO` | empty | `1`, `true`, `yes` or `on` runs the server on the demo provider: an invented market, invented headlines and signals, and paper accounts. The built-in providers then make no request to a real exchange; a module provider picked with an explicit `provider` still reaches its own source. Empty, `0`, `false`, `no` or `off` runs it live; any other value stops the start. See [Demo provider](data-providers.md#demo-provider). |
| `PROFITMAKER_DEMO_NOW` | empty (real clock) | Freezes the demo clock at an ISO 8601 time with a zone (`2026-06-01T12:00:00Z`) or an integer count of microseconds, so every answer repeats. For tests and screenshots. |
| `PROFITMAKER_DEMO_SEED` | `42` | Picks another invented market: an integer from 0 to 4294967295. A bad value in any `PROFITMAKER_DEMO_*` setting stops the start. |
| `PROFITMAKER_REMOTE_PROVIDERS` | empty | Path of a JSON file with more market data providers: another server that answers contract v1, or [Stream](api-v2.md#stream). Read at start; a bad file stops the start. Demo mode ignores it. |

In Docker, pass these settings through the service's `environment:` list: a value that sits only in Compose's `.env` file does not reach the container. `docker-compose.prod.yml` passes all three. Before you route traffic to a demo server, check that `/health` reports `demo: true`.

## News

The News widget, the news marks on the chart and the `news.*` commands read from a news-warehouse service, or from any
service with the same HTTP API (`GET /v1/news`, `GET /v1/sources`). Without an address they answer that this server has
no news source; everything else works.

| Variable | Default | What it does |
|---|---|---|
| `NEWS_WAREHOUSE_URL` | empty (no news) | Address of the service, `http://` or `https://`. A value that is not one counts as empty and is reported once in the log. |
| `NEWS_WAREHOUSE_TOKEN` | empty | Bearer token, when the service asks for one. It stays on the server. |

## Signals

The Signals widget, the signal marks on the chart and the `signals.list` command read from a control panel, or from any
service that answers `GET /api/v1/signals?symbol=&days=` with the schema `control-panel/signals/1`. A rule in the answer
can carry `evidence` (`verdict`, `trades`, `net_bp`, `moved_bp`): how it did in a test on real history. The server holds no
key for it: it passes on the sign-in token of the user who asks, and the service decides who may see signals. So signals
need [single sign-on](#single-sign-on-marketmaker-accounts), and a local install has them in demo mode only.

| Variable | Default | What it does |
|---|---|---|
| `CONTROL_PANEL_URL` | empty (no signals) | Address of the service. It receives your users' sign-in tokens, so it must be one you trust and `https://` (`http://` only on the same machine). Any other value counts as empty and is reported once in the log. |

## User secrets

A user can give the server a key of a data service, so that the server asks the service for them. Today that is the
[AssetFeed](https://assetfeed.com/api) key of the AssetFeed Mentions widget. The server never sends it back
([security](security.md#user-secrets-3670)). It keeps it in the first of these it has:

1. The keychain of the computer, in local mode. In demo mode a local server uses its memory instead.
2. Its database, encrypted with `USER_SECRETS_KEY`.
3. Its memory, until it restarts. Then users enter the key again, and the widget tells them so.

| Variable | Default | What it does |
|---|---|---|
| `USER_SECRETS_KEY` | empty (kept in memory) | 32 random bytes in hex or base64, for example from `openssl rand -hex 32`. Any other value stops the start. Keep a copy apart from the database backups: with another value the saved keys no longer open, and users enter them again. |

## Exchange keys

Where the server keeps the exchange keys of its users. What each place is good for, the full format and how to change the
master key: [key-sources.md](key-sources.md).

| Variable | Default | What it does |
|---|---|---|
| `KEY_SOURCES` | empty (every source that has its settings) | The sources to use, for example `db,env`: `auth`, `keychain`, `keybook`, `env`, `db`. A name the server does not know, or a source without its settings, stops the start. |
| `KEYS_MASTER_KEY` | empty (no accounts in the database) | 32 random bytes in hex or base64, for example from `openssl rand -hex 32`. Lets users keep exchange accounts in the server's database, encrypted with it. Keep a copy apart from the database backups. |
| `KEYS_MASTER_KEY_PREVIOUS` | empty | The master key before this one, while the saved accounts move to the new one (`keys:rotate`). |
| `EXCHANGE_ACCOUNTS_FILE` | empty | Path of a JSON file with exchange accounts, mode 600. |
| `EXCHANGE__<LABEL>__API_KEY`, `__SECRET`, `__EXCHANGE`, `__PASSWORD`, `__OWNER`, `__READ_ONLY` | empty | One exchange account per `<LABEL>`. It only reads until `__READ_ONLY` is `false`. |
| `EXCHANGE_ACCOUNTS_OWNER` | empty | The email of the user who has the accounts of the two rows above, where an account names nobody. That user must exist before the start. |
| `KEYBOOK_FOLDER` | empty (KeyBook is not used) | Local mode only: the folder of [KeyBook](key-sources.md#keybook) that holds exchange accounts, for example `profitmaker`. |
| `KEYBOOK_BIN` | empty (looked for in `PATH` and in the installed app) | The full path of the `keybook` program. |

## Single sign-on (MarketMaker accounts)

Only needed if your server accepts MarketMaker logins. A plain self-host can
leave all of these unset.

| Variable | Default | What it does |
|---|---|---|
| `AUTH_URL` | `https://auth.marketmaker.cc` | Auth service. Its JWKS verifies sign-in tokens. |
| `AUTH_AUDIENCE` | empty | Expected `aud` claim. Set it once the auth service issues tokens scoped to the terminal. |
| `AUTH_REQUIRED_SERVICE` | empty | If set, a token must carry a role for this service. |
| `AUTH_VERIFY_ISSUER` | off | `1` also checks the token's `iss` against `AUTH_URL`. |
| `AUTH_INTERNAL_URL` | `AUTH_URL` host | Address for server-to-auth calls that fetch stored exchange keys. |
| `AUTH_INTERNAL_SECRET` | empty | Shared secret for those calls and for usage metering. Without it, trading with stored accounts answers 503, unless a separate key service is set below. Keep it out of logs and git. |
| `EXCHANGE_KEYS_URL` | empty | Address of a separate key service. When set, stored exchange keys come from it and not from the auth service, and only with the user's session token (see [conditional orders](conditional-orders.md#sign-in)). |
| `EXCHANGE_KEYS_SECRET` | empty | This server's secret at that key service. Without it, trading with stored accounts answers 503: `AUTH_INTERNAL_SECRET` is never sent there. Keep it out of logs and git. |
| `PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS` | `90` | With a separate key service: the longest term, in days, for which a user may let a conditional order fire while they are signed out (see [conditional orders](conditional-orders.md#orders-that-fire-without-the-sign-in)). A whole number up to 365; `0` allows none. The server does not start with any other value. |
| `MODULES_ADMIN_SERVICE` | `profitmaker` | Service whose admin role may manage modules. |
| `USAGE_METERING_ENABLED` | `0` | Usage analytics for the hosted service. |

## Client (build time)

`VITE_*` values are baked into the JavaScript at build time. The browser can
read them, so never put a token there for a terminal other people use.

| Variable | Default | What it does |
|---|---|---|
| `VITE_SERVER_URL` | page origin in production, `http://localhost:3001` in dev | Where the client finds the server. |
| `VITE_API_TOKEN` | empty | Token the client sends when nobody is signed in. Handy for a personal terminal. |
| `VITE_AUTH_URL` | `https://auth.marketmaker.cc` | Auth service address for the sign-in button. |

The client looks for a token in this order: a MarketMaker sign-in, the token
saved in the provider settings, the token typed into the **Enter token** form
(kept in local storage as `profitmaker.apiToken`), then `VITE_API_TOKEN`.

## CLI and MCP

| Variable | Default | What it does |
|---|---|---|
| `PROFITMAKER_URL` | `http://localhost:3001` | Server the `profitmaker` CLI and MCP server talk to. |
| `PROFITMAKER_TOKEN` | empty | Bearer token they send. Usually your `API_TOKEN`. |

## How a request is authenticated

`/health` and `/api/auth/*` are open. Every other route needs
`Authorization: Bearer <token>`. The server tries the token as:

1. the `API_TOKEN`,
2. a local session from `/api/auth/login` (valid 30 days),
3. a MarketMaker sign-in token, checked against the auth service's keys.

A local install knows two more: the page token (`profitmaker open`), which
trades, and agent tokens, which work through commands and `/mcp` only and never
trade. See [security.md](security.md#local-mode-3580).

No token gives 401 `Access token required`. A token that matches none of
these gives 403 `Invalid token`. On `/api/v2` both come as the usual error body,
with the codes `UNAUTHORIZED` and `FORBIDDEN` (see [api-v2.md](api-v2.md)).