# FAQ

## Is it free?

The code is free to use, change and run for yourself. The license is MIT with
the Commons Clause, which forbids selling the software itself, or a hosted
service whose value comes mainly from it. Running it for your own trading is
fine.

## Hosted or self-hosted?

Start hosted at [terminal.marketmaker.cc](https://terminal.marketmaker.cc) to
see what it does. Self-host when you want to change the code, keep everything
on your own machine, or let an agent work with it on your server. See
[Introduction](introduction.md#two-ways-to-run-it).

## Where are my exchange keys?

Hosted: in the MarketMaker vault. Self-hosted: in the database of your server,
encrypted, or in its settings, as you choose. Installed on your computer: in its
keychain. The server takes them only to sign a request, and the browser never gets
them back. If an old version left keys in your browser, the terminal offers to
import or delete them. See [Key sources](key-sources.md) and [Security](security.md#keys-left-by-an-old-version).

## Which exchanges work?

Every exchange CCXT supports for market data, more than 100. Trading support
depends on what CCXT implements for that exchange.
`market_exchanges` (MCP) or `profitmaker market exchanges`
prints the list your server can serve.

## The terminal shows a yellow "needs an access token" banner

The server is up but did not accept this browser. Click **Enter token** and
paste the server's `API_TOKEN`, or sign in. See
[Self-host](getting-started.md#5-start-the-client).

## Live data does not update behind my proxy

Two things to check. `ALLOWED_ORIGINS` must hold your site's origin, or the
server refuses the live stream with 403. And the proxy must pass WebSocket
upgrades of `/api/v2/stream` (nginx needs the `Upgrade` and `Connection`
headers). See [Docker](docker.md#on-a-server-with-a-domain).

## Can an AI agent trade for me?

It can propose an order, and you decide. `orders.propose` puts the order on a
card in your open terminal with the agent's note; Confirm places it, Reject
drops it. An agent has no command that places an order by itself. Dashboards,
market data and modules are open to it.

## Can I add my own indicator or data source?

Yes. An indicator or a signal is a module with a widget. A data source is a
provider module. See [Write your first module](guide-first-module.md) and
[Data providers](data-providers.md).

## Does it run on a phone?

It runs in a mobile browser, but dragging widgets by touch is unreliable. A
desktop browser works best.