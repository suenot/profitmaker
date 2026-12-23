# profitmaker-module-listing

ListingAPIs widgets for the Profitmaker terminal: a realtime listing feed, 7d/30d
trends and global stats — powered by [ListingAPIs](https://listingapis.com).

## Widgets

- **Live Listings** (`listing.live`) — opens with the latest 50 listings, then
  adds new ones as they happen (SSE). On each new listing: feed entry, toast, sound and auto-restore of a
  minimized widget (all toggleable in widget settings; filters by exchange and
  type).
- **Listing Trends** (`listing.trends`) — trending tickers and exchanges by
  listing velocity, 7d/30d windows, with the change against the previous window
  of the same length.
- **Listing Stats** (`listing.stats`) — totals, 24h/7d/30d activity, top quote
  currencies.

## Terminal

The widgets are built with `@profitmaker/module-sdk/v2`, with Solid 2 bundled in, and the manifest asks for `"minTerminalApi": ">=2.0.0"`. Alerts go through the widget context: `ctx.notify` toasts and `ctx.reveal` brings a collapsed window back.

## Per-user billing

Live listings bill the viewing user's own ListingAPIs key, not the operator's:
the terminal mints a 168h service key per signed-in user through the
auth-service internal bridge (re-minted transparently on expiry) and opens one
upstream SSE stream per user. With each stream it reads the latest 50 listings
once, one more call on the same key. Per-user data is available to SSO-linked users
only — the mint is keyed on the auth-service account id, so terminal-local
accounts without an auth link see the `sign in required` state on Live. Each
of those users needs:

- the `listingapis` service role on their account at
  [auth.marketmaker.cc](https://auth.marketmaker.cc),
- an MM balance — live listing calls are billed per call to it.

Trends, Stats and the status badge run on the operator's shared
`LISTINGAPIS_API_KEY` (~3 calls / 5 min), so those widgets work for every user
regardless of role.

The Live widget surfaces its failure states as a banner, showing the server's
own message whenever it sends one: `sign in required` (no SSO-linked session),
`listingapis subscription required at auth.marketmaker.cc` (user lacks the
`listingapis` role), `MM balance exhausted — top up at auth.marketmaker.cc`
(upstream 402, relayed as a `billing` status while the stream keeps retrying),
and the retryable stream-pool / auth-service messages as sent.

## Setup

The terminal server reads env vars (Bun loads `.env` automatically):

```
AUTH_INTERNAL_SECRET=<internal secret shared with auth-service>  # required for Live
AUTH_INTERNAL_URL=https://auth.marketmaker.cc                    # optional override
LISTINGAPIS_API_KEY=<MM API key from auth.marketmaker.cc>        # optional, shared widgets only
LISTINGAPIS_API_URL=https://api.listingapis.com                  # optional override
```

`AUTH_INTERNAL_SECRET` is the same secret auth-service checks on the
`X-Internal-Secret` header of its internal routes — the per-user key bridge
needs it. The module never crashes on a missing var: without
`AUTH_INTERNAL_SECRET` it still installs and `/stream` answers 503; without
`LISTINGAPIS_API_KEY` the shared widgets show a configuration hint.

## Install

In the terminal: Module Store, Browse, `profitmaker-module-listing`, Install. The module is in the terminal's own list, so npm is not needed: the server downloads the archive from the GitHub Release and checks its hash.

Over HTTP, as an operator of the server:

```bash
curl -X POST http://localhost:3001/api/modules/install \
  -H 'content-type: application/json' \
  -H "x-modules-admin-token: $MODULES_ADMIN_TOKEN" \
  -d '{"name":"profitmaker-module-listing"}'
```

## Development

```bash
bun install
bun run test && bun run typecheck && bun run build   # dist/frontend/index.js + style.css, dist/backend/index.js
PROFITMAKER_DEV_MODULES=/abs/path/to/modules/listing bun run server:dev
```
