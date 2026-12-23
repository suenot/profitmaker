# Server API

The server answers on one port (`PORT`, 3001 by default) with HTTP and a
WebSocket.

| What | Where it is described |
|---|---|
| Market and account data, the live stream, commands (dashboards, widgets, groups, settings, orders) | [api-v2.md](api-v2.md) |
| Signing in, health, runtime | this page |
| Modules: install, update, their own routes | [modules.md](modules.md) |
| The agent host of a local install | [api-v2.md](api-v2.md#agent-host-local-install-contract-1110) |
| MCP over HTTP (`/mcp`) | [mcp.md](mcp.md) |
| Environment variables | [configuration.md](configuration.md#server) |
| The database | [storage.md](storage.md) |

## Without a sign-in

| Route | Answer |
|---|---|
| `GET /health` | the state of the process, see below |
| `GET /health/egress-ip` | `{ "ip", "recent" }`: the address exchanges see, for the IP whitelist of an exchange key (`null` until it is known), and every address seen in the last 24 hours. More than one means that the server goes out through a pool of addresses, and a key needs all of them |
| `GET /api/runtime` | mode, version, contract and features ([api-v2.md](api-v2.md#runtime)) |
| `/api/auth/*` | email sign-in, see below |

`GET /health`:

| Field | Meaning |
|---|---|
| `status` | `ok` while the process serves requests |
| `timestamp` | Server time, ISO 8601 |
| `version` | The release from the root `package.json`: the same number as the CHANGELOG entry and the git tag |
| `ccxtVersion` | The installed ccxt package |
| `uptime` | Seconds since the start |
| `db` | `true` when the database answers |
| `demo` | `true` when the server runs on the demo provider, see [Demo provider](data-providers.md#demo-provider) |

## Signing in

Every other `/api/*` route needs `Authorization: Bearer <token>`. Without a token
the answer is `401`, with one that is not valid `403`. These tokens work:

| Token | Who has it | May trade |
|---|---|---|
| `API_TOKEN` | scripts and agents of a server's owner; the user is `default@local` | no |
| Session | an account of this server, from `/api/auth/login` | yes |
| SSO token | a user of auth.marketmaker.cc | yes |
| Page token | the page of a local install | yes |
| Agent token | one agent session of a local install; commands and `/mcp` only | no |

The last two are described in [security.md](security.md#local-mode-3580).

### Email and password

For a self-hosted server. New accounts are off until `ALLOW_REGISTRATION=true`:
such an account has full access to the server.

```bash
# Create an account (with a first dashboard)
curl -X POST http://localhost:3001/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"trader@example.com","password":"secret123","name":"Trader"}'
# { "user": { "id", "email", "name" }, "token" }

# Sign in
curl -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"trader@example.com","password":"secret123"}'

# Who am I, sign out
curl http://localhost:3001/api/auth/me -H "Authorization: Bearer $TOKEN"
curl -X POST http://localhost:3001/api/auth/logout -H "Authorization: Bearer $TOKEN"
```

After 10 failed attempts for one email, or 30 from one address, within 15 minutes,
`/api/auth/login` answers `429` with a `Retry-After` header (seconds) for 15
minutes. A successful sign-in clears the counter of the email.

### API token

`API_TOKEN` needs no account and no sign-in. It belongs to one user
(`default@local`, created on first use), who has dashboards, groups and settings
like anyone else:

```bash
curl -X POST http://localhost:3001/api/v2/commands/dashboards.create \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Agent dashboard"}'
```

### SSO (auth.marketmaker.cc)

The browser gets a token through the shared `*.marketmaker.cc` session cookie; how
the page signs in and renews it is in
[architecture.md](architecture.md#central-accounts--sso). The settings are in
[configuration.md](configuration.md).

What the server checks:

- **Signature and time.** The token is signed with RS256 by a key of the auth
  service's public JWKS (any other algorithm is refused) and has not expired. The
  server keeps no shared secret for this.
- **Shape.** The token carries `sub`, `email` and a `roles` or `services` object.
  Anything else the auth service signs is not a sign-in.
- **Audience and issuer.** Not checked by default, because the auth service issues
  tokens for the whole ecosystem without them. `AUTH_AUDIENCE` and
  `AUTH_VERIFY_ISSUER=1` turn the checks on. `AUTH_REQUIRED_SERVICE` asks for a
  role of one service.
- **One account, one identity.** The first sign-in creates the user here and binds
  it to `sub`. An account with the same email that is not bound yet is bound; one
  bound to another identity is refused with `403`, so an email alone never opens
  somebody's account.

To check it after a deploy, with a real account: open the terminal signed in at any
`*.marketmaker.cc` site (the top bar shows the user's name), create a dashboard, see
that a second account does not have it, then log out.

## Errors

| Where | Body |
|---|---|
| `/api/v2/*` | `{ "error": { "code", "message", "retryable" } }`, see [api-v2.md](api-v2.md#http) |
| the sign-in, modules | `{ "error": "message" }` |

## For an agent

An agent works best through the [MCP server](mcp.md) or the [CLI](cli.md): both are
built from the command catalog. Over plain HTTP the same steps are:

1. `GET /api/runtime`: the server is up and speaks contract 1.
2. `GET /api/v2/commands`: every command with the JSON Schema of its input.
3. `dashboards.list`, then `widgets.add` with a type from `widgets.listTypes`.
4. `groups.create` for an instrument, `groups.assignWidget` to link a widget to it.
5. `market.ticker`, `market.candles` and the others for data; the
   [stream](api-v2.md#stream) for live data.
6. `orders.propose` for an order: the owner sees it in the open page and confirms
   it. An agent cannot place an order itself.

Changes appear in the open page at once.
