# Mock Provider Module (example)

A minimal **provider module**: it registers a server-side data provider with the
terminal's provider registry, so the terminal can serve market data from
something other than the built-in `ccxt`.

This one returns static/random data for the `mockex` exchange. It exists to show
the contract — a real provider would wrap a REST/WebSocket feed or a **native
binding** (e.g. a Rust implementation compiled to a Node.js napi addon, installed
with `bun add your-native-pkg`). Nothing in the contract assumes pure JS.

## How it works

On `start(ctx)` the module calls:

```ts
ctx.providers.register({
  id: 'mock',
  displayName: 'Mock Provider (example)',
  supportedExchanges: ['mockex'],
  priority: 150,
  create: (config) => makeMockInstance(config), // → ServerProviderInstance
});
```

The returned `ServerProviderInstance` implements `fetchTicker/OrderBook/Trades/
OHLCV/Balance`, `getCapabilities`, `getMarket`, and `watch` (plus an optional
`trading` block — omitted here, so the provider is read-only).

The host **auto-unregisters** every provider a module registered when the module
stops or is disabled — no manual cleanup needed (the `dispose()` in `stop()` is
belt-and-braces).

## Which provider answers

For every request the server takes the providers that serve the exchange, the
market and the data type, and asks them in this order:

- **Pinned:** a request with `provider=mock` goes to this provider only.
- **By priority:** the lowest `priority` number first, the next one when it fails.
  The built-in `ccxt` has `100`. A module's provider needs `101` or more and a
  list of exchanges (not `'*'`): a provider gets the account's keys, so a module
  must never take over an exchange the built-in one serves.

`mockex` is served by this module alone, so its requests come here without
pinning. The `X-Profitmaker-Provider` header of the
answer names the provider that gave it.

## Try it

1. Build: `bun run build`.
2. Start the server with this folder as a dev module and enable it:
   `PROFITMAKER_DEV_MODULES=/path/to/examples/provider-module` (see
   "Dev modules" in [docs/modules.md](../../docs/modules.md)).
3. Ask for data. `$TOKEN` is your API token:

   ```bash
   # lists "mock" with the module it comes from
   curl -s localhost:3001/api/v2/providers -H "Authorization: Bearer $TOKEN"

   # a mock ticker; the header X-Profitmaker-Provider says "mock"
   curl -si 'localhost:3001/api/v2/market/ticker?exchange=mockex&symbol=MOCK/USDT' \
     -H "Authorization: Bearer $TOKEN"
   ```

4. Disable the module: `mock` leaves the list, and `ccxt` keeps serving everything else.

## Permissions

Declares `"provider"` (registers a server provider) and `"market-data"` in its
manifest (`package.json` → `profitmaker.permissions`).