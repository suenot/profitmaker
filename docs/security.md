# Security

## Overview

Profitmaker is backend-required: all trading and private data go through the
**terminal server**, which talks to exchanges via CCXT. There are two ways to
authenticate, and exchange API keys live in a key source of the server
([key-sources.md](key-sources.md)), never in the browser:

- **Self-host** — sign in with an email and a password that exist only on your
  server (bcrypt, 30-day sessions). Exchange keys are kept in its database,
  encrypted, or in its settings.
- **Ecosystem SSO** — single sign-on via `auth.marketmaker.cc`. Exchange API
  keys are stored **server-side** in the auth vault; the browser never holds
  secrets. This is how the hosted terminal at `terminal.marketmaker.cc` runs.

Both modes share one rule: **every `/api/*` request requires a bearer token**,
and exchange secrets are never sent to any third party other than the exchange
itself.

## Authentication

The server accepts three kinds of bearer token (a local install adds the page
token and agent tokens, see [Local Mode](#local-mode-3580)), checked in order on every
`/api/*` request (`packages/server/src/middleware/authGate.ts`):

1. **`API_TOKEN`** — a server-to-server secret (env `API_TOKEN`). Maps to the
   single bootstrap user. Intended for agents, scripts, and `curl`.
2. **Local session token** — a random UUID issued by `POST /api/auth/login`,
   validated against the `sessions` table. Only its SHA-256 digest is stored,
   so a database dump or backup holds no usable bearer tokens.
3. **SSO JWT** — an RS256 token from `auth.marketmaker.cc`, verified against the
   auth service's **public JWKS** (`packages/server/src/services/ssoAuth.ts`).

If none match, the request is rejected (401 with no token, 403 with an invalid
one). The live stream (`/api/v2/stream`) takes the same tokens.

### Local auth (self-host)

`packages/server/src/services/auth.ts`:

- Passwords hashed with **bcrypt** (12 rounds, `@node-rs/bcrypt`).
- Login is throttled (`services/loginThrottle.ts`): 10 failures for one email or
  30 from one client IP within 15 minutes lock further attempts for 15 minutes
  (`429` with `Retry-After`). An attempt counts from its start, so attempts sent
  at the same time count too. Unknown emails count the same as real ones, so a
  lock does not reveal whether an account exists. Behind a private-network proxy
  (Traefik) the client IP comes from `X-Real-IP`; a public peer address is used
  as is.
- Sessions are random UUID tokens, stored as SHA-256 hashes, with a **30-day**
  expiry; expired sessions are swept hourly.
- `POST /api/auth/register | login | logout`, `GET /api/auth/me`.
- Sign-up is closed unless `ALLOW_REGISTRATION` is set. An account made here has
  full access to the server's API, and trades with the exchange accounts it owns.
- The terminal has a form for this sign-in on a self-hosted server (3.71.0).
  It keeps the session token in `localStorage` together with the address of the
  server that gave it, and sends it to no other. A script that runs on the page
  could read the token and act as the user until it ends or the user signs out;
  it could not read exchange keys.

### Ecosystem SSO

`packages/server/src/services/ssoAuth.ts`:

- Tokens are **RS256 JWTs**. The server verifies them with the auth service's
  **public JWKS** (`/.well-known/jwks.json`) — **no shared secret for token
  verification ever lives in this (public) repo**. The algorithm is pinned to
  `RS256` so a token can't assert a weaker alg.
- A verified SSO identity is bound to a local user row **explicitly** by
  `sso_user_id` (never silently by email). An email already bound to a different
  SSO identity is refused (returns null → 403), closing the account-takeover
  vector. Unbound existing emails are adopted once; unknown users are
  auto-provisioned.
- `auth.marketmaker.cc` is overridable for dev/staging via `AUTH_URL`.

In the browser (`packages/web/src/session/sso.ts`) the terminal runs on
a `*.marketmaker.cc` subdomain and shares the ecosystem **`mm_session` cookie**.
On load it silently bootstraps a session by calling auth's
`/api/v1/auth/session` with `credentials: 'include'`; a valid cookie returns a
fresh JWT, which becomes the bearer the terminal presents to its own server.

#### Multiple simultaneous logins

`packages/web/src/session/sessions.ts` holds **N ecosystem sessions at once, one
active**, in `localStorage` (`profitmaker.sso.sessions`).

- Switching makes another identity active; "Add login" adds one
  (`/login?prompt=login`) and keeps the others.
- Requests and the live stream always carry the **active** session's token.
- A token is renewed through the `mm_session` cookie once 80% of its life has
  passed. One past its `exp` is not sent any more: the page asks for a sign-in.

## Central Accounts (SSO mode)

In SSO mode, exchange API keys are **not** stored in this server or the browser.
They live in the `auth.marketmaker.cc` vault, encrypted there, and are fetched
server-to-server only when a call needs them.

### How a private call resolves keys

For balances, orders, positions, own trades, the ledger and order entry the page
sends the account's id (`account_id`), the exchange and the user's SSO JWT, never keys.

The server (`accountRequest` in `packages/server/src/market/queries.ts`) then:

1. Takes the caller from the bearer JWT (`getSsoContextFromRequest`). No
   sign-in, no account data.
2. Calls the **internal** endpoint
   `POST /api/v1/internal/exchange-credentials` with the server-only header
   `X-Internal-Secret` to fetch the decrypted keys for `{ accountId, want }`
   (`packages/server/src/services/authAccounts.ts`, `fetchCredentials`). The
   body carries the user's own session token (`user_token`), so the keys are
   given on the user's sign-in and not on the server's word alone. The endpoint
   is the auth service's (secret `AUTH_INTERNAL_SECRET`), or that of a separate
   key service when `EXCHANGE_KEYS_URL` is set (secret `EXCHANGE_KEYS_SECRET`).
3. Compares the exchange of the account, which comes with the keys, with the one
   the request names. Another one is `BAD_REQUEST`: keys never sign a request to
   an exchange they are not for. Every [key source](key-sources.md) checks this.
4. Attaches the keys to the CCXT config in-process and makes the exchange call.

**The browser never holds exchange secrets, and never sees either server secret.**
Resolved keys are cached in server memory only, for ≤60s, keyed by
`(ssoUserId|credentialId|want)`; they are never persisted and never logged.
Neither is the session token, and an error text that repeats it or a secret is
replaced before it reaches the page.

If the secret is unset, requests for an account answer 503 and the rest of the
server works.

### Sign-ins held for work with no request

With a separate key service, a conditional order that fires while the terminal is
closed and a private stream that reconnects need the owner's session token when no
request brings one. The server then keeps the newest token of that user
(`packages/server/src/services/heldSignIns.ts`):

- only while the user has an active conditional order or an open page;
- in memory only, never in the database, a log or an error text;
- until it expires, the key service refuses it, or the last such work ends.

A restart of the server loses the held tokens until the owner opens the terminal
again. A session token opens the owner's account across the ecosystem, which is
why it is not stored on disk.

### Permissions of single orders

An owner may let one conditional order fire while they are signed out
([how it works](conditional-orders.md#orders-that-fire-without-the-sign-in)). The
key service then keeps a standing grant, and the server's database keeps its id
with the order:

- the owner asks for it with a valid sign-in, for one order at a time; it is off
  unless they choose a term;
- the grant opens the keys of one account to this server alone. The id works only
  together with `EXCHANGE_KEYS_SECRET` and from the server's own address, so a copy
  of the database gives no keys;
- it ends with the order, at the latest after the term, and cannot be prolonged;
- the id never reaches a page, a log or an error text. Its use is in the
  [audit log](key-sources.md#audit) as `standing: true`.

While such orders wait, whoever takes over the server itself can trade on their
accounts until the grants end, also with the owners signed out. An operator who does
not want that sets `PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS=0`.

### Per-account access levels

Accounts can be shared with other ecosystem users at **read** or **trade**
level. The terminal manages them through commands
(`accounts.create`, `accounts.update`, `accounts.remove`,
`accounts.grants`, `accounts.share`, `accounts.revoke`; contract 1.12.0,
`packages/server/src/keys/authSource.ts`). They forward the
caller's own JWT to auth's `/api/v1/me/exchanges*`, so auth decides what the
caller may change. The commands need trade access and are never MCP tools: an
agent cannot add, change, share or remove an account.

Access is enforced server-side, with defense in depth:

- Orders, cancels, leverage changes and transfers always ask for `want: 'trade'`;
  nothing in the request can lower that.
- Private reads (balance, trades, orders, positions, ledger) request
  `want: 'read'`.
- If `want: 'trade'` is requested against a read-only grant, auth refuses, and
  `fetchCredentials` **also** refuses locally — a trade on a read grant is
  rejected with **403**.
- Auth reads for somebody else than the owner only with the account's separate
  read-only key pair. Without one, a person with **read** access is refused. For
  a person with **trade** access the server's API v2 then reads with the trading
  keys, which that person may use anyway; it asks auth for them as `trade`, so
  auth still decides.

### Account management is metadata-only in the browser

In the terminal (`packages/web/src/shell/accounts`) keys are typed into plain
inputs, read once when the form is sent and cleared. They are never in the
page's state, in browser storage or in a log. The page gets back metadata: the
last characters of the API key, whether there is a read-only key pair, the date
and, for the owner, the people the account is shared with.

### Keys left by an old version

The first versions of the terminal kept exchange keys in `localStorage`, in clear
text (`user-store`). A browser last used with such a version still holds them. The
terminal looks for them at every start (`packages/web/src/state/oldKeys.ts`) and
shows one notice that names the accounts, never the keys:

- **Import** sends each account to a key source of the server with
  `accounts.create`, the only place the keys go. It needs a sign-in where the
  server does. The keys of an account leave the browser only after the server has
  confirmed it; one that failed stays, with the reason.
- **Delete** removes them from the browser without sending them.

Accounts locked with the master password of the old version cannot be imported:
add them by hand, then delete them. When no account is left, `user-store`,
`encryption-salt` and `encryption-hash` are deleted. Keys that lay in a browser
unprotected are best replaced at the exchange, also after an import.

## Key Sources

API v2 takes exchange keys from a key source
([what each one is and how to set it up](key-sources.md); code in
`packages/server/src/keys`, #190). An account id names its source, as in
`db:<id>`; a bare id is a central account (`auth`).

**What holds for all of them.** Everything that needs keys goes through one
function, `resolveKeys`. It checks that the caller has this source, asks the source
for `read` or `trade`, and writes the audit line. A source refuses `trade` on a
read-only account. Keys are cached in memory for at most 60 s (`env` and `keybook` differ, see below). No command, error,
log line or metric carries them: a test makes every source fail with keys in the
failure and looks for them in all that comes out (`keys/registry.spec.ts`). Modules
and agent sessions get results, never keys. The API token has no exchange accounts
and does not trade.

**Threat model by source.**

| Source | At rest | Who can read the keys | What it does not protect from |
|---|---|---|---|
| `auth` | Encrypted in the vault of the auth service or the key service | The service, and this server for the time of a use, on the user's own sign-in, or on the permission of a waiting order | A stolen sign-in: it trades through the server until it ends, though it reads no keys |
| `db` | AES-256-GCM in the server's database, under `KEYS_MASTER_KEY` | Whoever has both the database and the server's environment | An operator of the server, or someone who takes over its process |
| `env` | Plain text in the environment or in a file with mode 600 | The user the server runs as, root, and whoever can see the container's settings | Any copy of that file or of the settings, backups included |
| `keychain` | The OS keychain | Programs of the owner of the computer, as the keychain allows | A program that runs as the owner, see [Local Mode](#local-mode-3580) |
| `keybook` | The owner's KeyBook vault | A program the owner confirmed in KeyBook, one entry at a time | A yes the owner gives without reading the question; the memory of the server while it keeps the keys |

- **`db`.** Each write has a random nonce. The user, the account id, the exchange
  and the read-only flag are bound to the encrypted text, so someone who can write to
  the database but lacks the master key cannot move an account to another user or
  turn a read-only one into a trading one. They can delete accounts or put back an
  older copy of a row. A row names the master key it was encrypted with by a short
  hash, which is how [rotation](key-sources.md#db) finds the ones to move. After a leak
  of the master key, change it **and** the API keys at the exchanges: old backups
  still open with the old one.
- **`env`.** Accounts are read once at the start and stay in the memory of the
  server while it runs. A file that others can read stops the start. An account reads
  only until its settings say `read_only: false`. Its owner is looked up by email
  once, at the start, and must exist by then: otherwise whoever registered that email
  first would get the account.
- **`keybook`.** The server runs `keybook mcp`, KeyBook's own interface for programs, and
  talks to it over its standard input and output: no port and no password of the vault.
  The program gets only the environment it needs, not the server's tokens. The server
  asks for entries of one folder (`KEYBOOK_FOLDER`), names the account and the purpose in
  each question, and never repeats what KeyBook says in an error. Keys stay in memory
  longer than the 60 s of the other sources, up to 15 minutes after the last use and
  8 hours in all, because an open terminal reads every few seconds. KeyBook asks for
  reading and for trading separately. A question that comes from an agent session says
  so, and a yes to the owner does not open trading to agents: their
  [policy](#local-mode-3580) still decides.
- **On the way.** The page sends keys only over https, to a loopback server or to its
  own origin.

Whatever the source, the server has the plain keys in memory while it signs
requests. Give it keys without withdrawal rights, bound to its IP address.

## No Keys in a Request

The API takes no exchange keys in a call: an account is named by its id, and the
server gets the keys from its key source. Keys reach the server only when an account
is added or its keys are replaced (`accounts.create`, `accounts.update`).

## User Secrets (3.67.0)

A user secret is a key of a data service that the server uses for its user, such
as the AssetFeed API key (`packages/server/src/services/userSecrets.ts`, #276).
Exchange keys are not among them. Until 3.67.0 the browser kept the AssetFeed key
in `localStorage`, where any script on the page could read it.

- **Where.** The OS keychain in local mode (item `secret:<userId>:<name>`), else the
  `user_secrets` table, else the memory of the process until it stops.
- **In the database** a secret is sealed with AES-256-GCM under `USER_SECRETS_KEY`,
  with a random nonce per write. The user id and the name are bound to it, so a row
  copied to another user does not open. A copy of the database without that key
  gives no secrets away. Whoever has both the database and the server's
  environment can read them.
- **Never answered.** `assetfeed.key` says whether a key is set and where it is
  kept. No command, error or log line repeats it.
- **Page only.** `assetfeed.setKey` and `assetfeed.removeKey` are not MCP tools or CLI
  commands, an agent token gets `FORBIDDEN`, and a module widget cannot call them.
  The API token of the server can, as it stands for the owner.
- **On the way.** The page sends a key only over https, to a loopback server or to its
  own origin. The same holds for `accounts.create` and `accounts.update`.

## Local Mode (3.58.0)

**Where the keys are.** In the OS keychain of the owner's machine (macOS
Keychain, libsecret, Windows Credential Manager) through `Bun.secrets`,
service `cc.marketmaker.profitmaker`. Each account's keys are one item
(`account:<id>`); the list of accounts, metadata only, is another
(`accounts:<userId>`). Keys are added and replaced from the terminal page
(`accounts.create`, `accounts.update`), read from the inputs once and never
sent back. With `PROFITMAKER_DEMO` on, a local server keeps the keys you enter in
its own memory instead and never opens the keychain.

**Who trades in local mode.** Only the page token
(`PROFITMAKER_PAGE_TOKEN` in `state/env`, mode 600, written by
`profitmaker setup`) and an SSO session get trade access and account data.
The page token never leaves the server through an endpoint: any local process,
another OS user's included, can call `GET /local-config`, so that answers only
the API token. The owner runs `profitmaker open`. It reads `state/env` and
writes a one-time file (600) that sends the browser to the terminal with the
token in the URL fragment, which reaches no server and no log; the page keeps it
for its origin and clears the address bar. Without a page token nothing trades
locally (`features.keychain` is off). The API token reads and writes the
terminal, and an agent places nothing: it proposes orders (`orders.propose`)
that the owner confirms in the page. The commands that add, change or remove
an account need trade access, so they are never MCP tools.

**Agent sessions (3.60.0).** The agent host of a local install
([profitmaker-agent](https://github.com/suenot/profitmaker-agent)) runs the
owner's Claude Code or Codex beside the terminal. It writes
`PROFITMAKER_HOME/agent/host.json` (mode 600) with its loopback address and a
random key of that run, and removes it when it stops. The server ignores the
file when it belongs to another user, is readable by others or names another
host than 127.0.0.1.

- The page asks `POST /api/v2/agent/dock` with its page token and gets the
  host's address and a dock token: an expiry time and its HMAC under the host
  key, good for 15 minutes. The page token never goes to the host, so a process
  that took the host's port learns nothing it can use on the server.
- The host asks `POST /api/v2/agent/tokens` with its key and gets one token per
  session. The owner's policy sets `access` (`read` or `write`) and `accounts`
  (whether the session reads the local exchange accounts). `trade` does not
  exist for these tokens.
- An agent token opens commands (`/api/v2/commands`) and `/mcp`, nothing else:
  no other route, no stream, no dock. It proposes orders; it cannot place, confirm
  or cancel one, nor add or remove an account, nor set or remove a user secret.
- Tokens are kept in memory as hashes, at most 32 at a time. One ends when it is
  revoked, when it expires (12 hours by default, a week at most), and with the
  host run or the server run that made it.

**Threat model.** The keychain protects keys at rest and from other users of
the machine; the page token keeps other users and the API token from trading.
A program running as the owner (an agent with a shell included) can read
`state/env` and so the page token. An agent token limits what a session does
through the server; it does not fence a shell. When that matters, run agents in
the agent host, not in the owner's shell. On macOS a Seatbelt profile closes the
state, configuration and data in `PROFITMAKER_HOME` to every process of a
session. Linux has no such profile yet, and on both systems the profile says
nothing about the owner's other files. The API token is still served to any
local process: it reads and writes the terminal layout and can propose orders,
which only the owner's page confirms. Use exchange keys without withdrawal
rights.

## KuCoin Broker Pro (hosted only)

When the hosted terminal routes KuCoin trades, it attributes them to the
MarketMaker broker for rebate (`packages/server/src/services/ccxtCache.ts`, and
`server-rs/src/providers/tradersdk/partners.rs` in the Rust server). The
broker partner leg is read from server-side env vars
(`KUCOIN_BROKER_{SPOT,FUTURES}_{PARTNER,KEY,NAME}`); the **broker key is an HMAC
secret kept server-side only** — it is never exposed to the browser and never
prefixed `VITE_`. Self-host installs are unaffected: with no broker env vars set,
the attribution is a no-op.

## API Key Tiers

Following the original Kupi terminal philosophy, create separate exchange API
keys with the minimum permissions for each use:

| Tier | Permissions | Use Case |
|------|------------|----------|
| **Read-only** | balances, orders, trades, positions | Market data, portfolio display |
| **Trading** | place / cancel orders | Order management |
| **Withdrawals** | withdrawals | Reserved — not used by the terminal |

A read-only account (or a read-only **grant**) is enforced
server-side: trade operations are rejected with 403, so a read-only key can't be
misused.

**Best practices:**

- Bind keys to your IP address on the exchange.
- Use read-only keys/accounts when you only need market data.
- Rotate keys immediately if you suspect compromise.

## Security Considerations

### Mitigations

- **No exchange keys in the browser** — they live in a key source of the server;
  the page only names the account. [Keys left by an old
  version](#keys-left-by-an-old-version) are offered for import or deletion.
- **Every endpoint authenticated** — `/api/*` requires a bearer token (`API_TOKEN`,
  local session, or SSO JWT via public JWKS). Only sign-in and `/api/runtime`, which
  says how the server runs, answer without one.
- **RS256 + JWKS** — SSO tokens are verified with the auth service's public key;
  the alg is pinned, and no token-signing secret is in this repo.
- **Server-side access enforcement** — read-only grants can't trade (403),
  enforced by both auth and the terminal server.
- **Short credential cache** — fetched keys live in server memory for ≤60s and
  are never logged.
- **A trail of key use** — every trade and, at most once a minute, every reader of an
  account is in the server's log ([audit](key-sources.md#audit)).

### Remaining risks

- **A self-hosted server over plain HTTP** — without TLS the sign-in, the
  account data and the exchange keys you add travel in the clear on the network.
  The page refuses only a plain HTTP server other than its own. Run the server on
  localhost or behind TLS.
- **Server compromise** — the terminal server briefly holds plaintext keys in
  memory while a call is in flight (both modes); protect the host.
- **`AUTH_INTERNAL_SECRET` / `EXCHANGE_KEYS_SECRET` / `API_TOKEN` leakage** —
  these are server-to-server secrets; keep them out of the browser, logs, and the
  repo. `EXCHANGE_KEYS_SECRET` alone gives no keys: the key service also asks for
  the user's session token, or for the grant of a waiting order from the database.
- **`KEYS_MASTER_KEY` leakage** — with a copy of the database it opens every
  exchange account kept there. Store the two apart.
- **XSS / malicious browser extensions** — could read the sign-in (SSO JWT or
  session token) from localStorage and act as the user, but not read exchange keys
  that are already saved.

### Recommendations

1. Bind API keys to your IP on the exchange and prefer read-only where possible.
2. Run the server behind TLS; set a strong `API_TOKEN`.
3. Keep `KEYS_MASTER_KEY`, `AUTH_INTERNAL_SECRET`, `EXCHANGE_KEYS_SECRET` and `API_TOKEN` server-side only — never `VITE_`.
4. Rotate exchange API keys regularly.