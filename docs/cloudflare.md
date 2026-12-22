# Running the server on Cloudflare Workers: what we measured

**Short answer: the server does not run on Workers, and we do not recommend porting it.** ccxt, the exchange library, does work there. The exchanges are the problem: several of the biggest refuse or throttle requests that come from Cloudflare's addresses. Run the server on your own machine or VPS ([Docker](docker.md)) and choose where it keeps keys in [Key sources](key-sources.md).

This page records the test behind that answer, made on 2026-12-22 with ccxt 4.5.98 and a temporary Worker that has since been deleted. Issue: [#344](https://github.com/suenot/profitmaker/issues/344).

## Exchanges, as seen from Cloudflare

One request to a public address of each exchange, from Durable Objects placed in Europe, Asia, Oceania and North America. Each row is a small sample, not a guarantee: exchanges change these rules without notice.

| Exchange | Europe, Asia, Oceania | North America |
|---|---|---|
| Binance spot, `api.binance.com` | refused, 403 | refused, 451 (restricted location) |
| Binance spot, `api-gcp.binance.com` | works | refused, 451 |
| Binance spot live stream | works | refused, 451; the market data only host works |
| Binance futures, REST and stream | refused, 403 | refused, 403 |
| Bybit | works | refused, 403 |
| OKX | works, but throttled (below) | answers |
| Bitget, Deribit | refused, 403 | refused, 403 |
| Kraken | fails, 526 | fails, 526 |
| KuCoin | answers a single request; loading its markets was refused, 429 | answers a single request |
| Hyperliquid | answers, sometimes 429 | answers |
| Coinbase | refuses a request without a `User-Agent`, 400; with one it answered in eastern Europe and Asia | not checked with a `User-Agent` |
| Gate, MEXC, HTX, Bitfinex, WhiteBIT | works | answers |

**OKX counts requests per address, and a Worker shares its address with other Cloudflare customers.** Of 20 ticker requests sent at least 0.3 s apart, 14 were refused in Europe and 13 in Asia (`50011 Too Many Requests`). Bybit answered 20 of 20 in the same test.

Only public data was tested. Orders were not sent. For the same reason, a shared and changing address, a key that is limited to an IP address cannot be used from a Worker.

## ccxt in Workers

It works, including `watchTrades` and `watchOrderBook`, with two changes:

1. ccxt takes the Workers runtime for Node and loads `undici` and `ws`, which fail there. A module imported before ccxt fixes the check:

   ```js
   Object.defineProperty(globalThis.WorkerGlobalScope, Symbol.hasInstance, { value: () => true });
   ```

2. ccxt sends requests with `redirect: 'error'`, which needs the compatibility flag `fetch_redirect_error`.

| | Three exchanges | All of ccxt |
|---|---|---|
| Upload, not minified | 4.1 MiB (0.7 MiB gzip) | 19.5 MiB (3.0 MiB gzip) |
| Start of the Worker (limit 1 s) | 0.10 to 0.14 s | 0.48 s |

CPU time on Cloudflare, from its own log:

| Work | CPU |
|---|---|
| Bybit: load markets, ticker, order book, 500 candles | 0.22 s |
| OKX: the same | 0.25 to 0.28 s |
| Gate: load markets | 0.57 s |
| Bybit: load markets, then 20 s of BTC/USDT trades and order book (1,142 updates) | 0.68 s |

## The free plan

| Limit of the free plan | What a terminal needs |
|---|---|
| 10 ms of CPU per request to a Worker | Loading the markets of one exchange takes 20 to 60 times more, so exchanges would have to live in a Durable Object. |
| CPU per request to a Durable Object | The documentation gives 30 s and, in another place, "the same limits as any Workers". **Not checked:** the test account is on the paid plan, where an object ran for 27 s. |
| 13,000 GB-s of Durable Object time a day | An object with open exchange streams cannot sleep. One that is awake all day uses about 11,060 GB-s, 85% of the limit. A second does not fit. |
| 100,000 Durable Object requests a day | Messages from the browser count 20 to 1, which is little. The documentation does not say whether messages from an exchange, on a connection the object opened, count too. If they do, one busy Bybit symbol (57 messages a second) uses up the day in about 10 hours. |
| 128 MB of memory | In Node, the heap with all of ccxt loaded is 55 MB, and the markets add 18 MB for OKX, 19 for Bybit, 31 for Gate and 56 for Binance. An object on Cloudflare held five exchanges without being stopped, but there is no spare room to count on. |
| D1: 5 million rows read and 100,000 written a day | Accounts, dashboards and settings of one user are far below this. |

## Keys in your own Cloudflare account

- **Secrets Store** does not fit. A secret is bound to a Worker when the Worker is deployed, so the terminal could not add an account while it runs.
- **Encrypted rows** in D1 or in the storage of a Durable Object, with the master key as a Worker secret, do fit. This is the design of the [`db`](key-sources.md#db) source.

There is no `cloudflare` key source today. It was meant for a server that runs on Workers. With the server elsewhere, it would hand the keys to that server for every request, so whoever takes over the server would get them, as with `db`.

A different shape would: a small Worker in your account that keeps the keys and **signs** requests, while the server sends them from its own address. The keys would never leave your account, and the Worker could refuse to sign a withdrawal. This is an idea, not a plan; nothing of it is built or tested.
