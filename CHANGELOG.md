# Changelog

All notable changes to this project are documented in this file.

The format follows Keep a Changelog and versions follow Semantic Versioning.

## [Unreleased]

## [4.21.0] - 2027-01-02

Server 0.50.0, web client 1.37.0, CLI 2.19.0, contract 1.35.0, listing module 0.4.1.

### Added

- **A module can bring an exchange to the Rust server (#437).** Market data, live streams, accounts and orders of such an exchange come from the Bun process that runs the modules. The server remembers what each module brings, so the lists of providers and exchanges start nothing; a request for the exchange starts the process, and an open stream keeps it running. Keys go only to the provider of their own exchange. Nothing runs on the Rust server yet.

### Changed

- **A module cannot take the id of a provider of the server.** `ccxt`, `ccxt-accounts`, `demo` and `tradersdk` are refused on both servers, and the module does not start. Before, a request that named such an id could reach the module.
- **The priority of a provider of a module is a whole number** from 101 to 4294967295. Another one is refused, and the module does not start.

### Fixed

- The example of a provider module returns its balance in the shape that the server reads. The example does not trade, so the terminal does not ask it for a balance; a module made from it that does trade would have shown none.

## [4.20.0] - 2027-01-02

Server 0.49.1, web client 1.37.0, CLI 2.19.0, contract 1.35.0, listing module 0.4.1.

### Added

- **Open a pair on chosen exchanges from a link (#539).** Links such as `/?pair=ETH/BTC&exchanges=binance,kucoin` (with optional `market=spot|margin|futures`) wait for sign-in and workspace load, validate each exchange and pair against public market data, create a new dashboard named after the pair with one group, a chart and an order book per exchange in a grid fitting the window, and replace the query with `#dashboard/<id>` so reloads never create a duplicate dashboard. Unknown exchanges or unavailable pairs show a message naming them while valid exchanges still open; malformed input (missing `pair`, more than 6 unique exchanges, disallowed characters or oversized values) is refused with a message and creates nothing. With `market=futures` a plain `BTC/USDT` opens the perpetual `BTC/USDT:USDT`. Unknown query parameters are ignored, and links never select an account or modify existing dashboards. Right-clicking a dashboard tab now offers **Copy link** to build a shareable link for that dashboard's pair and exchanges. Thanks to @KasenDing (#541).

## [4.19.2] - 2027-01-01

Server 0.49.1, web client 1.36.1, CLI 2.19.0, contract 1.35.0, listing module 0.4.1.

### Fixed

- **The Rust server also refuses an account that cannot work (#534).** 18 exchanges need credentials that an account here has no field for, such as a wallet address or a private key. The Bun server refuses them since 4.19.1, but the Rust server still saved such an account when a client called `accounts.create` directly. Now it answers `NOT_SUPPORTED` with the same text, names the missing credentials and saves nothing. Saved accounts are not changed. The list of these exchanges is in `server-rs/ccxt-exchanges.json` and is generated from ccxt, so an update of ccxt keeps it right. The Rust server is not in production yet; the Bun server and the terminal work as in 4.19.1. Thanks to @KasenDing (#535).

## [4.19.1] - 2026-12-31

Server 0.49.1, web client 1.36.1, CLI 2.19.0, contract 1.35.0, listing module 0.4.1.

### Fixed

- **An account that cannot work is no longer saved (#466).** 18 exchanges sign requests with a wallet address, a private key, an account id, a uid or a login, and the terminal has no fields for them yet. Adding such an account (Hyperliquid, for example) used to succeed, and then every balance and order on it failed. Now the account form names the missing credentials and does not save, and `accounts.create` answers `NOT_SUPPORTED`. Saved accounts are not changed. The Rust server does not have the check in its API yet. Thanks to @KasenDing (#532).

## [4.19.0] - 2026-12-31

Server 0.49.0, web client 1.36.0, CLI 2.19.0, contract 1.35.0, listing module 0.4.1.

### Added

- **Isolated margin balances, transfers and orders on Binance, Bitget and KuCoin (#497).** Contract 1.35.0 adds per-pair isolated margin balances (`account.balances` with `wallet: "isolated"` and optional `symbol`, returning `pairs` with `free`, `used`, `total`, `borrowed` and `interest`), per-pair isolated wallet transfers (`needs_symbol` on `account.transferWallets`, `symbol` on `account.transferBalances` and `account.transfer`), and `margin_mode: "isolated"` across orders, open/all order lists, cancels and own trades on Binance, Bitget (classic) and KuCoin (classic; balances and transfers also work on KuCoin unified accounts). Bitget unified accounts refuse isolated margin operations and KuCoin unified accounts refuse isolated margin orders with `NOT_SUPPORTED` before anything is sent. The Place Order widget offers the margin modes reported by `market.info` (`Cross` and `Isolated` when supported), reads the chosen pair's isolated balance instead of cross margin (and resolves clean `wallet: "cross"` balance params on OKX and Gate), and resets the loan choice back to `none` after each order or margin mode change; the Transfer widget prompts for a trading pair when moving funds into or out of an isolated margin wallet. Thanks to @KasenDing (#528).

## [4.18.0] - 2026-12-30

Server 0.48.0, web client 1.35.0, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Changed

- **ccxt 4.6.0 (#529).** Exchange library update from 4.5.99. KuCoin unified accounts now use KuCoin's v2 order API.

### Added

- **Margin mode and loan in Place Order and order proposals (#495).** On `margin` markets, the Place Order widget now shows Cross mode and the loan choices offered by `market.info` (**No loan**, **Borrow what is missing**, **Repay debt**), always starting on **No loan** and resetting after each order or on a change of account, exchange or symbol. With **No loan**, sizes stay capped by the free balance as on spot; with **Borrow what is missing**, the form shows how much each side would borrow above the free balance (noting that market orders are an estimate and that interest runs until repaid). Agent order proposals on `margin` display mode and loan on their own line, and borrowing proposals flag it in both the dialog title and the confirm button. Thanks to KasenDing (#527).
- **Cross margin orders on Bybit, OKX and Gate (#496).** Cross margin orders, order listings, cancels, own trades and order proposals now work on Bybit (`none`, `borrow`), OKX (`none`, `borrow`) and Gate (`none`, `borrow`, `repay`). Before sending an order, the server reads live account settings (`GET /v5/account/info` and `GET /v5/spot-margin-trade/state` on Bybit, `GET /api/v5/account/config` on OKX, `GET /api/v4/unified/unified_mode` on Gate) without changing any setting, refuses mismatches naming the setting to adjust on the exchange's site, and on OKX accounts that borrow automatically refuses `loan: "none"` market buys (whose cost is unbounded) and checks the precision-rounded order cost against free balance under a per-account/currency placement lock so `loan: "none"` never triggers an unwanted loan. On Gate, cross margin requests always pass `unifiedAccount: true` so ccxt sends `account: "unified"` instead of `cross_margin`. Thanks to KasenDing (#526).

## [4.17.6] - 2026-12-30

Server 0.47.1, web client 1.34.4, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Fixed

- **Margin rules on the Rust server (#511).** With `market: "margin"`, placing, proposing and canceling orders and reading `account.orders` and `account.myTrades` need `margin_mode`. With any other market all of them refuse `margin_mode`, and placing and proposing also refuse `loan`, with the same `BAD_REQUEST` as the Bun server. The Rust server used to ignore these fields. `market.info` there now reports empty `margin_modes` and `margin_loans`, since it places no margin orders. Thanks to PatrikPavlin (#525).

## [4.17.5] - 2026-12-29

Server 0.47.1, web client 1.34.4, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Fixed

- **Orders over WebSocket (#512).** An order or cancellation goes over REST when its socket closes before the message is written. It used to fail with an error although nothing had been sent. Thanks to PatrikPavlin (#524).

## [4.17.4] - 2026-12-29

Server 0.47.0, web client 1.34.4, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Fixed

- **Banners on a phone (#522).** The token and connection banners no longer cover the widget header: the widget area starts below them.

## [4.17.3] - 2026-12-29

Server 0.47.0, web client 1.34.3, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Fixed

- **Balance and Leverages on a phone (#520).** Asset and pair names are no longer cut off: a narrow widget shows fewer columns and puts the rest under the name.

## [4.17.2] - 2026-12-29

Server 0.47.0, web client 1.34.2, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Changed

- **A loading screen instead of a blank page.** While the scripts load, the page shows the name of the terminal and what is loading.

## [4.17.1] - 2026-12-29

Server 0.47.0, web client 1.34.1, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Changed

- **The first screen appears sooner (#517).** The scripts it needs come in one file instead of about 65, the stylesheet is in the HTML, and the hosted terminal connects to its API and sign-in service before the scripts run.

## [4.17.0] - 2026-12-29

Server 0.47.0, web client 1.34.0, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Added

- **The terminal works on phones (#515).** Below 768px wide one widget fills the screen and a bottom bar switches between widgets and adds them. The header fits, touch targets are larger, and saved window positions are not changed.
- **`robots.txt` and `llms.txt` on the hosted terminal (#514).**

### Changed

- **Faster and quieter first load (#514).** A signed-out page no longer loads the chart engine, asks for candle history or gets 401 answers from the session check. The "New dashboard" button is outside the tab list, which fixes an accessibility error, and the active dashboard tab scrolls into view.

## [4.16.0] - 2026-12-29

Server 0.47.0, web client 1.33.0, CLI 2.19.0, contract 1.34.0, listing module 0.4.1.

### Added

- **Cross margin orders on Binance, Bitget and KuCoin, contract and server (#494, #510, thanks @KasenDing).** Contract 1.34.0 adds `margin_mode` (`cross` or `isolated`, required with `market: "margin"`, refused elsewhere) on `orders.place`, `orders.propose`, `orders.cancel`, `orders.cancelAll`, `account.orders` and `account.myTrades`, `loan` (`none`, `borrow`, `repay`, defaulting to `none`) on `orders.place` and `orders.propose`, and `margin_modes` / `margin_loans` on `market.info`. The Bun server maps cross margin and explicit loan fields per exchange (`sideEffectType` on Binance, `loanType` on Bitget, `autoBorrow`/`autoRepay` on KuCoin) for placing, listing, canceling and own trades, always sending the loan field including for `none`. Other exchanges, `isolated`, trigger orders, attached take profit or stop loss, `reduce_only` and `conditional.create` on margin are refused with `NOT_SUPPORTED` before anything is sent.

### Changed

- **Orders and cancellations through ccxt use WebSocket where supported (#444, #507, thanks @KasenDing).** Reading an account's orders or positions warms its `ccxt.pro` order WebSocket in the background; once open and authenticated, matching orders and cancellations go over that socket instead of REST, with a reply deadline tied to the exchange timeout and no REST resend if an answer is lost. Margin orders, unchecked exchanges, sockets not ready yet, and orders with parameters an exchange's WebSocket method drops or rejects stay on REST.

## [4.15.0] - 2026-12-29

Server 0.46.0, web client 1.33.0, CLI 2.19.0, contract 1.33.0, listing module 0.4.1.

### Added

- **A Sandbox mark on sandbox accounts (#505, #506, thanks @KasenDing).** The server says which accounts hold a sandbox key, and the account list, the order forms and the account selectors show it, so virtual money does not look like real money. A keychain account added before this release gets the mark after its keys are replaced.

- **The first part of a server in Rust, for less memory and CPU (#380, #395, #402, #415).** `server-rs` answers `/health`, `/api/runtime`, the command catalog, the providers and the market reads of the demo market, with the same sign-in and the same errors as the Bun server. It serves the live stream too: tickers, order books, trades, candles and footprints, with the switch to another provider and back. Without demo mode it reads 24 real exchanges through the tradersdk library, with trades and order books over their WebSockets. Under the same load it takes about a tenth of the memory of the Bun server: 65 MB against 643 MB with eight real exchanges open. The numbers and the way to repeat them are in `docs/server-load.md`. It keeps dashboards, widgets, groups and settings in the SQLite file of the Bun server, tells every open page of a person what changed, and passes commands on to an open page. People sign in with an email and a password too, and an account made on one server works on the other. They add, change, remove and share exchange accounts, and keys that the Bun server encrypted open in it, so nobody enters them again. It reads what an account holds: balances, positions, orders, own trades and leverage, on paper accounts of the demo market and on real exchanges. Open orders come from the private stream of the exchange, and an open page hears of each change at once (#420). It places and cancels orders and sets leverage, over the WebSocket of a real exchange first and over REST where there is none, and handles the orders that an agent proposes. An order whose answer is lost is looked for by its client order id and is never sent twice. On paper accounts it moves funds between wallets too. It keeps conditional orders and places them when the price is there, also after a restart and, with the owner's permission, while the owner is signed out. Modules work on it too, in a Bun process of their own that starts when a module is asked and stops when nothing uses it, without the secrets of the server (#437). The 80 exchanges that only ccxt knows work the same way: market data, streams, accounts and orders come from a second Bun process, apart from the modules, that runs only while somebody needs such an exchange (#437). On the other 24 exchanges it gives the ledger of an account, the transfers between its wallets and the leverage of contracts without a position (#443). An account can have a sub-account on it as well: the name is kept with the keys and goes along with orders, reads and transfers. Thanks to PatrikPavlin for that part (#485, #489). Nothing runs on it yet.

### Fixed

- **The Rust server no longer uses the spot account for margin (#498).** On the exchanges that go through tradersdk, orders, cancels, open orders, own trades, positions and balances with `market: "margin"` went to the spot account. Now they are refused with `NOT_SUPPORTED` and nothing is sent, as on the Bun server. Prices, order books, trades and candles of margin markets work as before. Thanks to PatrikPavlin (#500).
- **The Rust server refuses a margin stop loss at once (#501).** `conditional.create` and `orders.propose` took a margin order that could never be placed, so a stop looked set and failed only when its price was reached. Both now answer `NOT_SUPPORTED`, as on the Bun server.

## [4.14.0] - 2026-12-29

Server 0.45.0, web client 1.32.0, CLI 2.19.0, contract 1.32.0, listing module 0.4.1.

### Added

- **Trade on virtual money in the sandbox (#503).** A Binance, Bybit or OKX account with a key of sandbox.marketmaker.cc places orders there, with no other setting. Orders, balances and the private stream go to the sandbox, market data stays that of the exchange. On any other exchange such a key is refused. The Rust server does the same, on tradersdk 0.16.0.

## [4.13.0] - 2026-12-28

Server 0.44.0, web client 1.31.0, CLI 2.19.0, contract 1.32.0, listing module 0.4.1.

### Added

- **The edit form shows if an account has a sub-account, and can remove it (#486).** Before, the form could only replace the name. The answer of `accounts.list` has a new field `has_sub_account` (contract 1.32.0): true or false where the server can tell, never the name itself. Thanks to PatrikPavlin for the work (#490).
- **A MarketMaker account keeps the name of a sub-account too (#491).** Orders and transfers on CEX.IO now work with an exchange account kept there. Before, the terminal refused to save the name.

## [4.12.0] - 2026-12-28

Server 0.43.0, web client 1.30.0, CLI 2.19.0, contract 1.31.0, listing module 0.4.1.

### Added

- **Orders and transfers work on CEX.IO (#454).** The exchange takes orders only for a named sub-account, and the terminal had no place for the name, so every order failed. Now an account has a sub-account field, in the terminal, in the `accounts.create` and `accounts.update` commands and in every key source on your side (server database, keychain, KeyBook, environment). Funds move between the main wallet and the sub-account, and the balance is that of the sub-account, which orders spend. An order without a sub-account is refused before it is sent. An account kept in a MarketMaker account cannot store the name yet: the terminal says so and saves nothing. Thanks to KasenDing for the work (#482).

### Fixed

- **A margin account no longer trades on the spot account (#468).** Orders, open orders, cancels and own trades with `market: "margin"` went to the spot account of the exchange without a word. Now ccxt exchanges refuse them with `NOT_SUPPORTED` and nothing is sent. Balances and transfers of the margin wallet work as before. Margin orders themselves come later, with a choice of cross or isolated margin. Thanks to KasenDing for the fix (#483).

## [4.11.4] - 2026-12-27

Server 0.42.3, web client 1.29.3, CLI 2.19.0, contract 1.30.0, listing module 0.4.1.

### Fixed

- **Market orders work on Hyperliquid (#467).** Before, every one was refused: the exchange has no market orders, and the server did not send the price that a replacement needs. Now it reads the current price and sends a limit order that fills at once, at most 5% from that price. What does not fill is cancelled and never stays on the book. Without a fresh price nothing is sent. Markets that builders run on Hyperliquid work too. Thanks to PatrikPavlin for the fix (#480).
- **The Trades list stays where you scrolled it (#462).** New prints pushed the rows you were reading out of view. Now they stay in place, and the button "Newest" brings you back to the live end. Thanks to PatrikPavlin for the fix (#479).

## [4.11.3] - 2026-12-27

Server 0.42.2, web client 1.29.2, CLI 2.19.0, contract 1.30.0, listing module 0.4.1.

### Fixed

- **Orders work on an exchange that a module brings (#452).** Before, every one was refused with `NO_PROVIDER`: the server offered it to ccxt, which does not know the exchange. Reads of such an exchange no longer try ccxt first either. For the exchanges ccxt knows nothing changes.

## [4.11.2] - 2026-12-27

Server 0.42.1, web client 1.29.2, CLI 2.19.0, contract 1.30.0, listing module 0.4.1.

### Fixed

- **Turning a module off ends its live data (#453).** A subscription served by the provider of a stopped module went on forever with the old data. Now it moves to another provider that serves the exchange, or ends with `NO_PROVIDER`. Thanks to BalderSKY for the fix (#474).
- **Live Listings keeps its rows in time order and shows the date (#379).** History and live rows are sorted by the time the row shows, a row from another day carries its date, and a row whose listing is later than its detection says in its title when the listing starts. Thanks to MikeFTV for the fix (#473). It is in version 0.4.1 of the listing module: upgrade it in the Module Store.

## [4.11.1] - 2026-12-26

Server 0.42.0, web client 1.29.2, CLI 2.19.0, contract 1.30.0.

### Fixed

- **DOM Ladder shows a losing position in red (#458).** The whole line of the position took the color of its side, so a long position at a loss was green. Now the side keeps its color and the PnL has its own: green for a profit, red for a loss, no color at zero. Thanks to BalderSKY for the fix (#459).

## [4.11.0] - 2026-12-26

Server 0.42.0, web client 1.29.1, CLI 2.19.0, contract 1.30.0.

### Changed

- **"Kept by Exchange" is offered only where the exchange keeps the order you asked for (#315, #463).** The terminal used to repeat what ccxt says about the whole exchange. Now it answers per market, from a list of nine exchanges whose requests were read field by field: Binance, Bybit, OKX, Bitget, Gate, KuCoin, HTX, BingX and Hyperliquid. The table is in `docs/conditional-orders.md`. On the other exchanges the server keeps the order. No order was placed with real money for this; that check stays open in #315.

### Fixed

- **A stop entry kept by the exchange opens a position (#463).** On Bybit contracts, KuCoin futures, Bitget USDT-margined and HTX coin-margined contracts it went out as an order that may only close one, so it did nothing or closed a position you wanted to keep.
- **A take profit or a stop loss is never dropped without a word (#463).** Binance, Gate, KuCoin spot and BingX spot filled the entry and ignored them, so nothing protected the position. Such an order is now refused before it is sent.
- **Trigger orders waiting on the exchange are in the Orders tab and can be canceled (#463).** Most exchanges keep them in a list of their own, which nobody read.
- **The Orders tab works on Binance (#464).** It showed an error of ccxt instead of the orders of the account.
- **Hyperliquid orders will not carry the 0.01% fee and the referral code of ccxt (#465).** Nobody paid it: accounts of Hyperliquid cannot be connected yet (#466).

## [4.10.1] - 2026-12-26

Server 0.41.1, web client 1.29.1, CLI 2.19.0, contract 1.30.0.

### Fixed

- **Trades and candles missed during a short break are read when the connection is back (#388).** Before, the tape went on as if nothing had happened, and the clusters, bubbles and delta built from it were wrong without a word. Each trade is still in the tape once. Some exchanges keep only seconds of public trades (Bybit spot gives the last 60), so a longer break cannot be filled there: Trades and the Scalper then show a dashed line at the place, with the time without data.
- **Trades on Binance have the same id live and in the history (#388).** The live stream gave single trades and the history gave trades joined by order, so at the start of a tape the same trade could be counted twice. Now both give the joined ones.
- **The page is back on the live stream seconds after a server restart (#460).** After more than 7 seconds without the server it waited up to a minute and read prices over HTTP meanwhile. Now it connects as soon as the server answers again.

## [4.10.0] - 2026-12-26

Server 0.41.0, web client 1.29.0, CLI 2.19.0, contract 1.30.0.

### Fixed

- **Fast clicks in the DOM Ladder and the Scalper are no longer lost (#389, #432).** While one order waited for the exchange, every other click was dropped without a word. Orders at different prices, on the other side and cancels of different rows now go out at once. Only a repeat is ignored: the same price and side again, or the cancel of an order that is already being canceled; the status line says so. Cancel all, close and flatten also go out at once, and the status line says when an order was still on the way and may have been missed.
- **AssetFeed Mentions works with a key of a small plan (#397, #455).** The widget asked for 30 days, which such a key does not include, and then said that the key was wrong. It now starts with 7 days. A window that the key does not include, used-up credits and a rate limit each have their own message, and only a rejected key asks for the key again. When only the sentiment request fails, the counts still show, with the reason next to them. There is also a window of 14 days.

## [4.9.2] - 2026-12-26

Server 0.40.2, web client 1.28.1, CLI 2.18.0, contract 1.29.0.

### Fixed

- Live trades, order books and tickers work on the 31 exchanges that ccxt has no live streams of, for example bitbank, Delta and bitFlyer: the server polls them. Before, such a subscription failed (#450).
- An exchange that nobody knows is answered with `NO_PROVIDER`, over HTTP and in the stream. Before, the answer was an internal error (#450).

## [4.9.1] - 2026-12-25

Server 0.40.1, web client 1.28.1, CLI 2.18.0, contract 1.29.0.

### Fixed

- The live ticker of an exchange that does not push it is read every 5 seconds. It was read every 10 minutes, so the price in the order form could be that old (#442).
- Orders on Bitvavo can be placed and canceled. The exchange wants a number for the trader or bot with each of them, and the server did not send one, so every order was refused before it left (#445).
- A live subscription reports the failure of its exchange, and the server goes over to polling or to another provider, also when the connection to the exchange is gone. Before, the page could wait for data for ever (#441).
- A request for a folder below `/modules/<id>/assets/` answers 404. Before, it answered 500 (#439).

## [4.9.0] - 2026-12-25

Server 0.40.0, web client 1.28.0, CLI 2.18.0, contract 1.29.0.

### Added

- The leverage of an order, on exchanges where each order carries its own: KuCoin futures, Bitfinex perpetuals and coin-margined contracts of HTX. Before, every order there went out with the default of the exchange, 1x on KuCoin and HTX and 10x on Bitfinex, whatever the owner meant. Place Order, DOM Ladder and Scalper have a field for it and remember it for the account and the pair. The confirmation, the estimate of the margin and the card of an agent's proposal name it (#428).
- The same for scripts and agents: `leverage` in `orders.place`, `orders.propose` and `conditional.create`, and `order_leverage` in `market.info`, which says where it works. Other exchanges keep the leverage as a setting of the account and refuse the field with `NOT_SUPPORTED` (contract 1.29.0, #428).

### Fixed

- Orders on coin-margined contracts of HTX work. The exchange wants to know whether such an order opens or closes a position, and the server did not say it, so every one was refused (#435).
- The trade buttons of the DOM Ladder go to a second line in a narrow window. Before, "Cancel all" could end up outside it (#428).

## [4.8.0] - 2026-12-25

Server 0.39.0, web client 1.27.0, CLI 2.17.0, contract 1.28.0.

### Added

- Own orders on the live stream: the channel `orders` of contract 1.28.0. A page gets the open orders of an account once and then each order that changed, so a fill shows at once and nobody asks for the list every two seconds. A fill also makes the page read the positions, own trades and balances of the account right away. Only the new server in Rust streams orders so far. This server answers `NOT_SUPPORTED`, and the page goes on asking for the list as before (#420).

## [4.7.6] - 2026-12-25

Server 0.38.6, web client 1.26.0, CLI 2.17.0, contract 1.27.0.

### Fixed

- The keys of an exchange account go only to the exchange of that account. A request that names an account of one exchange and another exchange gets `BAD_REQUEST` with the text "this account is of okx". Before, the server signed the request with these keys and sent it to the named exchange, which refused them. Other names of the same exchange still work, such as `binanceusdm` for `binance` (#413).

## [4.7.5] - 2026-12-25

Server 0.38.5, web client 1.26.0, CLI 2.17.0, contract 1.27.0.

### Fixed

- Two conditional orders of one OCO group can no longer both go to the exchange. Before, a take profit and a stop loss reached within the same second were both placed. Now the second one waits for the outcome of the first (#418).
- A conditional order that was cut off by a stop of the server no longer stays `triggered` for good. At the next start the server looks it up on the exchange by its client order id and marks it placed or failed. It never sends the order twice (#414).
- A conditional order whose price came while the database did not answer stays on watch. Before, the server forgot it until the next restart (#414).
- The server stops cleanly. It waits up to 8 seconds for the orders on their way to the exchange, and the Docker container now passes the stop signal to it. Before, `docker stop` ended with a kill after 10 seconds (#414).

## [4.7.4] - 2026-12-25

Server 0.38.4, web client 1.26.0, CLI 2.17.0, contract 1.27.0.

### Fixed

- A command for an exchange account with the id `.` or `..` answers "not found". Before, the server asked auth.marketmaker.cc for another address, with the sign-in of the person who sent the command (#410).

## [4.7.3] - 2026-12-25

Server 0.38.3, web client 1.26.0, CLI 2.17.0, contract 1.27.0.

### Fixed

- The limit on failed sign-ins with an email and a password counts an attempt from its start. Before, it counted after the password was checked, so attempts sent at the same time passed it together. Update a server that people can reach from the internet (#406).

## [4.7.2] - 2026-12-25

Server 0.38.2, web client 1.26.0, CLI 2.17.0, contract 1.27.0.

### Fixed

- An answer to a command for an open page (`ui:result`) counts only when it comes from a page of the person the command was sent to. Before, the server took it from any signed-in page that knew the random id of the command (#403).

## [4.7.1] - 2026-12-25

Server 0.38.1, web client 1.26.0, CLI 2.17.0, contract 1.27.0.

### Added

- **A test suite for the API that runs against any server (#383).** `packages/contract-tests` speaks HTTP and WebSocket only and checks every answer against the contract: market data, state, accounts, trading on paper, proposals and the stream. By default it starts the server of this repository; settings point it at another one, also one in another language.

### Changed

- ccxt 4.5.99 (#391). It fixes the listen key of Binance account streams and several Gate, Hyperliquid, Bitstamp and Kraken Futures answers, and adds Kalshi. Gate now calls the currency Nano XNO, as the other exchanges do.

### Fixed

- **The order book answers for any `limit` on every exchange (#392).** KuCoin, HTX, Bitfinex and Binance futures take only certain depths, and the server passed the number on as it was: the answer was "The exchange is temporarily unavailable". LBank answered an empty book for a large limit. The server now asks for the nearest depth the exchange takes and cuts the answer to `limit`. Where an exchange has fewer levels, the book is shorter.
- A command whose body is not JSON, and a path under `/api/v2` that does not exist, now answer the error object of the contract. Before, they answered plain text, so a client that reads the error code failed on the answer itself (#384).
- Deleting a group unbinds its widgets on the server too, as the contract says. Before, they kept the id of the deleted group, and other open pages were not told (#385).

## [4.7.0] - 2026-12-24

Server 0.38.0, web client 1.26.0, CLI 2.17.0, contract 1.27.0.

### Added

- **Signals say whether the rule behind them beat chance (#381).** Every rule in the Signals widget has the verdict of a test on real market history: Beat chance in a test, No better than chance in a test, Too few trades to judge, or Not tested on history. History shows the numbers: the trades, the mean result of a trade after costs, and the same for the same signals moved to other dates. The card of a signal mark on the chart has the verdict too.
- `signals.list` answers with `test` for each rule. It is missing when the source says nothing about a test.

### Changed

- `signals_list` tells agents to say the verdict with every signal, and not to give the confirmed state of a rule that has not passed as a reason to trade.
- Demo mode has invented test results. None of the invented rules passes.

### Fixed

- The Signals widget said that the rules were never tested on real market history, also after they were. The line at the bottom now sums up the rules shown.

## [4.6.1] - 2026-12-23

Server 0.37.1, web client 1.25.1, listing module 0.4.0, contract 1.26.0.

### Added

- **Live Listings opens with the latest 50 listings (#377).** It used to stay empty until the next listing appeared. This costs one more ListingAPIs call each time a live stream opens, on the key of the user who opened it.

### Changed

- Listing Trends has column titles, and the last one says what the change is compared with: the previous 7 or 30 days.
- Listing Stats calls pairs with an unknown quote currency "other", not "?".

### Fixed

- **Widgets of the listing module follow the theme again (#376).** They read colour variables that the client does not have, so there were no borders, the chosen tab looked like the others, and rises and falls had one colour. A test now checks the stylesheets of our modules against the list in `docs/theming.md`.
- Listing widgets fit a narrow window. Trends and Stats were cut off at the right edge. Now Stats wraps its totals, Trends hides the third column and Live Listings hides the type.
- The Docs widget said that modules are npm packages only. It now names all three sources: the terminal's own list, the link of an archive, and npm.

The module does not update by itself: open Module Store, Browse, and press Upgrade, then restart the server.

## [4.6.0] - 2026-12-23

Server 0.37.0, web client 1.25.0, CLI 2.16.0, module SDK 3.1.0, listing module 0.3.2, contract 1.26.0.

### Added

- **Modules install without npm (#366).** The terminal carries its own list of modules, and Browse in the Module Store shows it as soon as it opens. The first one is `profitmaker-module-listing` 0.3.2. Its archive comes from GitHub Releases and is checked against the SHA-256 in the list.
- **Install from a link.** An operator can paste the https link of a module archive (`.tgz` made with `bun pm pack`). The same works through `modules.install` with `url` in the API, MCP and CLI. The Installed tab shows which site such a module came from.
- `modules.search` says where each module comes from: `source` is `catalog` or `npm`.

### Changed

- When npm does not answer, the module search shows the terminal's own list and says that npm is not available. Before, the search failed.
- Browse offers Upgrade when the list or npm has a newer version of an installed module.
- **README and docs say which version they describe (#372):** version 4, on SolidJS 2, with one API. The README still had v3 in its title.

### Fixed

- Installing another version of a module whose code had already run kept the old code running under the new version number. Now the module waits for a restart of the server, and the Module Store says so.
- **A dropped connection to an exchange no longer reads as "Internal server error" (#368).** The server now says that the exchange is unavailable, and the client tries again.
- **The advice about an IP whitelist names every address of the server.** A server behind a pool of addresses showed one of them, so the key was refused again after the user added it. `GET /health/egress-ip` returns the addresses of the last 24 hours in `recent`.
- **Trades: the time no longer runs into the price in a narrow widget (#369).** Each column now gets the room its values need. When the widget is too narrow for all four, Total is hidden.

### Removed

- **The database tables `data_providers` and `widget_settings` (#347).** Nothing has used them since 4.0.0. The server drops them at the first start of this version. To keep their rows, first run `pg_dump -t data_providers -t widget_settings` (PostgreSQL) or copy the database file (SQLite).

## [4.5.0] - 2026-12-23

Server 0.36.0, web client 1.24.0, CLI 2.15.0, contract 1.25.0 (#362).

### Added

- **A stop loss, a take profit or a trailing stop can change its distance with time.** "By time" in Place Order replaces the one percent with up to 10 steps: for example 10% until 30s, 2% until 1m, 0.5% after that. The time counts from the fill of the entry. The form shows where the level is now and where it ends up, and remembers your steps ([docs/conditional-orders.md](docs/conditional-orders.md#distance-by-time)).
- The server moves the level when a step starts and checks the last price at once. If the price is already past the new level, the position closes then, without waiting for the next trade.
- Such an order is always kept by the server, also when the widget is set to "Kept by exchange", and it closes at market. After a restart the server goes on with the step that is due by then.
- User Trading Data marks these orders "by time" and lists the steps in the tooltip.
- In the API: `steps` and `entry_price` in `conditional.create` and on an order, and `features.conditional_steps` in `GET /api/runtime`. An older server does not take steps, and Place Order does not offer them there.

## [4.4.0] - 2026-12-23

Server 0.35.0, web client 1.23.0, CLI 2.14.0, contract 1.24.0 (#329). This matters where the server takes exchange keys from a separate key service (`EXCHANGE_KEYS_URL`); elsewhere orders already fired without a sign-in, and nothing changes.

### Added
- **A stop, a take profit or a trailing stop can fire while you are signed out.** Place Order has a new choice, "Without sign-in": No, 1, 7, 30 or 90 days. The order then also fires after you sign out or the server restarts, and the form shows the date until which it can. It starts at No, and the widget remembers what you chose ([docs/conditional-orders.md](docs/conditional-orders.md#orders-that-fire-without-the-sign-in)).
- The permission is for that one order. It ends when the order is placed, fails or is canceled, and at the latest on that date.
- If the key service refuses the permission for the take profit and stop loss of an order that has just filled, they are set for the time of your sign-in and the form says so. The position does not stay without protection.
- `PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS` sets the longest term on your server: 90 days unless set, 0 to allow none.
- In the API: `without_sign_in_us` in `conditional.create`, `without_sign_in_until_ts_us` on an order and `limits.conditional_without_sign_in_us` in `GET /api/runtime`. The audit log marks keys taken on such a permission with `standing: true`.

## [4.3.1] - 2026-12-22

Server 0.34.1 (#360). The web client and the contract are unchanged.

### Fixed

- **A missing or refused token on `/api/v2` answers with an error code.** The reply was a plain string, `{"error":"Access token required"}`; now it is the documented error body with `UNAUTHORIZED` (401) or `FORBIDDEN` (403). The statuses are the same, and other `/api` routes keep the plain string. A client that read `error` on `/api/v2` as text should read `error.message`.

## [4.3.0] - 2026-12-22

Server 0.34.0 (#356). The web client and the contract are unchanged.

### Added
- **An order that got no answer is looked for on the exchange.** When the exchange is silent for 5 seconds or the connection breaks, the server searches the open and recent orders by the client order id. If the order is there, you get it as placed instead of "Order not confirmed". If it is not, the message says that the server looked, and the outcome stays unknown: the order may still be on its way ([docs/api-v2.md](docs/api-v2.md)).
- Orders from the DOM ladder and the scalper, and API orders without a `client_order_id`, now get one from the server, so they can be found too.

### Fixed
- **Orders from the order form reach Gate.** Gate takes a client order id of up to 28 characters and the form makes 32, so the order was refused before it was sent. The server now turns an id into the form each exchange takes: also for Hyperliquid, Bitfinex, Backpack, WOO and HTX futures.
- Orders on Crypto.com and Coinbase now carry your client order id. It was dropped without a word.
- **Closed orders show up on Bybit, OKX, Bitget, KuCoin, Gate, Kraken and other exchanges without a single list of all orders.** "Show closed orders" gave an empty list there. The open, filled and canceled orders are now read apart and put together.

## [4.2.0] - 2026-12-22

Web client 1.22.0 (#349). The server is unchanged.

### Security
- **Exchange keys an old version left in your browser no longer stay there unnoticed.** The first versions kept them unprotected in the browser's storage. If yours still has them, the terminal shows which accounts they belong to and offers to import them into the server's key storage or to delete them. Keys leave the browser only after the server has confirmed the import; an account that failed stays, with the reason ([docs/security.md](docs/security.md#keys-left-by-an-old-version)).
- Accounts locked with the master password of the old version cannot be imported. The notice names them, so you can add them by hand and delete the old copy.

### Removed
- Leftovers of the first client in the browser: the old theme and a backup copy of the dashboards.

## [4.1.1] - 2026-12-22

Web client 1.21.1 (#354). The server is unchanged.

### Fixed
- **The chart no longer loads forever for a guest.** A server with sign-in gives the candle history only to signed-in users. The chart now says "Not signed in" and asks you to sign in, and it loads by itself once you do. A history refused for another reason shows that reason.
- With the REST data source, the order book, trades, DOM ladder, scalper, heatmap and footprint ask a guest to sign in too. They showed "Access token required" over an empty widget. After the sign-in they load at once, not at the next poll.

## [4.1.0] - 2026-12-22

Contract 1.23.0, types 0.29.0, server 0.33.0, web client 1.21.0 (#348).

### Added
- An error of `orders.place` or `account.transfer` can carry `"outcome": "unknown"`: the request got no clear answer and may have been carried out ([docs/api-v2.md](docs/api-v2.md#http)).

### Fixed
- **An order that timed out no longer says "Try again".** The exchange may have taken it, so a second try could open the position twice. The order form, the DOM ladder, the scalper, the emergency close and confirmed proposals now say "not confirmed" and tell you to check the open orders and positions first. A transfer says to check both wallets.
- The same holds when the terminal loses the server while an order is on its way.
- For scripts: these errors are `"retryable": false` now. They were `true`, which invited an automatic second order. Reads, cancels and leverage changes stay retryable.

## [4.0.1] - 2026-12-22

Server 0.32.1 (#351). Update from 4.0.0 if you have modules installed.

### Fixed
- **An installed module built for terminal API 1 no longer takes the server down.** 4.0.0 checked the API only on install, and the common range `>=1.0.0` also admits 2.0.0. So a module installed before the update started, called `ctx.io`, which is gone, and the server ended and restarted in a loop. Now the check runs on every start, and an open range counts as API 1. The module stays installed, and the Module Store says which version it needs.
- **An error a module does not catch stops that module, not the server.** The Module Store shows the error.
- A module that failed once is tried again at the next start of the server. Before, it stayed off until someone disabled and enabled it.
- Upgrade takes over the manifest of the new version and clears the old error. A module that was refused starts at once, without a restart.

## [4.0.0] - 2026-12-22

The terminal has one client, built with SolidJS, and one API, v2. If you use the
terminal in a browser, nothing to do: dashboards, settings and sign-ins stay.
If you wrote a script or a module for 3.x, read Removed.

Contract 1.22.0, types 0.28.0, server 0.32.0, web client 1.20.0, module SDK 3.0.0, MCP 2.14.2, CLI 2.13.2 (#311).

### Removed
- **The React client** (`packages/client`). It was kept as a way back since 3.50.0. Six widget types existed only there and are gone: the second Trades variant, the data provider demo, the notification test and three debug widgets. A saved widget of such a type shows a placeholder with a remove button.
- **The v1 HTTP API and Socket.IO**, with the second port 3002. Everything they did is a command or a query of API v2 on the port of the server: `POST /api/v2/commands/:name`, `GET /api/v2/market/*`, `GET /api/v2/account/*` and the stream at `/api/v2/stream` ([docs/api-v2.md](docs/api-v2.md)). A reverse proxy no longer needs a route for `/socket.io` or port 3002. `GET /health` has no `socketPort`.
- **Module SDK 1**: the React widget wrappers in the page and `ctx.io` in a module's backend. SDK 3 keeps the widget API of SDK 2 (`defineWidget`, `mount(el, ctx)`, `solidWidget`), so a module on SDK 2 with the `/v2` entry keeps working. The server refuses to install a module that asks for an older terminal API and says so ([docs/modules.md](docs/modules.md)).
- **The old copies of your workspace in localStorage.** The SolidJS client moved dashboards, groups and settings to IndexedDB on the first visit; now it deletes the old keys, after the new copy is saved. If the browser refuses IndexedDB, the old keys stay (#279).
- `scripts/control-demo.ts`: `scripts/stage3-scenario.ts` shows the same on API v2.

### Changed
- The state commands (dashboards, widgets, groups, settings) work on the database directly instead of calling the server's own HTTP routes.
- The test with real accounts runs only with `PM_LIVE=1` and your own token and account ids.
- The reference screenshots of the E2E suite come from the SolidJS client. The speed check no longer compares two clients: it fails when moving or resizing a window writes elsewhere in the page.
- README and docs are rewritten for one client and one API; the first-module guide was followed step by step and works.

### Fixed
- **A page opened while the server ran in demo mode cannot trade after a switch to live, and the other way round.** The page tells the server which mode it was opened in; on a mismatch the server refuses the order and the page asks for a reload.
- A chart no longer says "No data" while its history is loading, and no longer stays empty when the history was asked for before the sign-in was done.
- Exchange keys that the exchange has just refused are read again at once on the next try, so a corrected key works without a wait.
- Cancel all reports why an order was not canceled in words safe to show, not in the raw text of the exchange library.
- A light theme no longer starts with a dark flash. The page has its icon, manifest and description again.
- Agents are no longer offered widget types the terminal cannot draw.
- The settings of Place Order no longer say that stop orders are missing.
- The example provider module has a priority below the built-in provider, so installing it does not take over live data.

## [3.72.0] - 2026-12-22

Contract 1.21.0, types 0.27.0, server 0.31.0, SolidJS client 1.19.0, MCP 2.14.2, CLI 2.13.2 (#343).

### Added
- **Keep exchange keys in KeyBook.** On your own computer the terminal can take the keys from your [KeyBook](https://github.com/suenot/keybook-core) vault, so no key is stored in Profitmaker. KeyBook asks you, with a fingerprint or a password, before it gives a key. Set `KEYBOOK_FOLDER` to the vault folder with your exchange entries ([step by step](docs/key-sources.md#keybook)).
- Keys you confirmed stay in the memory of the server for 15 minutes after the last use and 8 hours at most, so an order does not wait for a new question each time. If you say no, reads do not ask again for 5 minutes, while a new order asks at once.
- **Exchange accounts** says which key source did not answer, such as a locked vault, and offers to try again. Balances and orders of its accounts load as soon as it answers.
- `accounts.list` marks accounts whose keys need a person (`attended`) and names the sources that did not answer (`unavailable`).

### Changed
- Accounts from KeyBook use only the stops the exchange keeps. The server cannot ask for a key while you are away, so it refuses to keep a stop, a take profit or a trailing stop for them, and the order form says so before you send the order.
- When the agent in the terminal needs an account from KeyBook, the question in KeyBook says that the agent asks. The `API_TOKEN` cannot use these accounts.

## [3.71.0] - 2026-12-22

Contract 1.20.0, types 0.26.0, server 0.30.0, SolidJS client 1.18.0, MCP 2.14.1, CLI 2.13.1 (#190, #341).

### Added
- **Trade on your own server without a MarketMaker account.** A self-hosted server now signs people in with an email and a password, in the terminal, and keeps their exchange accounts itself. Set `KEYS_MASTER_KEY`, open `ALLOW_REGISTRATION` while you create your account, then add exchanges under **Exchange accounts** ([step by step](docs/key-sources.md)).
- **Choose where exchange keys are kept.** The database of your server, encrypted with your master key; its settings or a JSON file next to them; the keychain of your computer; or the MarketMaker account. One server can use several, and each account shows its place. `KEY_SOURCES` limits the choice.
- Accounts from the server settings only read until you set `read_only` to false for them, and belong to the one user you name.
- `bun run keys:rotate` moves the saved accounts to a new master key.
- The server log tells who used the keys of which account and for what, never the keys: a line for each use for trading, and at most one a minute for reading.
- A guide to writing your own key source, with a complete example for HashiCorp Vault.

### Changed
- Sign-in on the page takes effect at once. Live data and charts that were refused before it load without a reload.
- Account tools for agents and scripts work with the token of any user who has exchange accounts, not only with a MarketMaker sign-in. The `API_TOKEN` still has no accounts and cannot trade.

### Fixed
- The Docker image serves the terminal again. Since 3.50.0 it answered 404 at `/`, because the server looked for the page in the folder of the old client (#341).
- The guides name the right port of the development page (5173) and the folder of the built client.

## [3.70.0] - 2026-12-22

Contract 1.19.0, types 0.25.0, server 0.29.0, SolidJS client 1.17.0, MCP 2.14.0, CLI 2.13.0 (#299).

### Added
- **Footprint keeps its bars through a reload.** The server now adds up the trades and keeps up to 60 bars of every length, from 5 seconds to 5 minutes, while the symbol is watched and for 5 minutes after. Before, a reload left one or two bars on a busy pair. The very first view of a symbol still starts from the recent trades the exchange lists; the line under the chart says since when the server has them.
- The same bars for scripts and agents: `GET /api/v2/market/footprint`, the `footprint` topic of the stream ([how](docs/api-v2.md)), the MCP tool `market_footprint` and `profitmaker market footprint`.

### Changed
- **Footprint outlines fewer, more telling imbalances.** A cell next to an empty one used to count whatever its size, so on short BTC bars over a third of the cells were outlined. A cell must now hold at least 3 % of the bar's volume; change it with `min %` in the toolbar, 0 brings the old rule back.
- Footprint in the SolidJS terminal needs this server version. With an older server the widget says to update it.

### Fixed
- Footprint found no imbalances on coins whose price step is coarser than the automatic row height, for example SOL and LINK on short bars. Rows now follow the price step of the exchange.
- Footprint bars shorter than a minute show the seconds under them, where up to twelve in a row had the same time. Times, volumes and deltas no longer run into each other when there are many bars.
- The price watch the server keeps for conditional orders is its own and never counts as a user's paid subscription, so it cannot be refused once ticker streams have a price.

## [3.69.0] - 2026-12-22

Contract 1.18.0, server 0.28.1, SolidJS client 1.16.0 (#277, #325, #338).

### Added
- **Choose microseconds or milliseconds for trade times.** The time menu in the status bar has a switch under the time zones, and your choice is remembered. Before, only the React client could change it.
- Data Provider Debug (dev builds) lists the requests the page sent to the server: time, method, path, status and duration, newest first, with a filter. It keeps the last 300 in memory, never their contents, and hides values in an address that look like secrets.

### Fixed
- A widget added through the API or MCP without a title shows its name, for example "User Trading Data", not its type.
- **The server log no longer repeats the same warning about the price list every minute.** It says once when the list is rejected, not received or loaded again, why, and which prices stay in use (#325).

## [3.68.0] - 2026-12-22

Contract 1.18.0, server 0.28.0, SolidJS client 1.15.0 (#330).

### Added
- **A terminal that stays open keeps you signed in.** Before, a tab open longer than its sign-in (24 hours, or 30 days when remembered) lost trading and account data until a reload. Now the page renews the sign-in in time, once for all its tabs, also after the computer wakes. Orders kept by the server that need your sign-in stay able to fire for as long as a terminal is open.
- When the sign-in is really over, for example because you signed out on another page, the top bar shows **Sign in again**. A notice says what stopped working and how many orders kept by the server will not fire until you do.
- Stream: a signed-in connection takes a newer token of the same user (contract 1.18.0, [how](docs/api-v2.md)), so a renewal neither interrupts market data nor loses a command in flight.

### Fixed
- The "server needs an access token" and "Backend disconnected" banners covered the top bar, with the sign-in button the first one points to. They now stand under it. After your sign-in ends, only "Sign in again" shows.
- A sign-out during a renewal in another tab wins: the renewal cannot sign the browser in again.
- Two sign-ins of different users sent at once on one stream connection no longer make it receive the events of both.
- Removing a notification from the history also closes its toast.

## [3.67.0] - 2026-12-22

Contract 1.17.0, server 0.27.0, SolidJS client 1.14.0, MCP 2.13.0, CLI 2.12.0 (#276).

### Added
- Commands `assetfeed.mentions` and `assetfeed.key` (MCP `assetfeed_mentions`, `assetfeed_key`): your agent can read the mentions of a coin and whether a key is set. It never gets the key, and it cannot set or remove one.
- Server setting `USER_SECRETS_KEY` lets a hosted server keep such keys over a restart, encrypted in its database ([how](docs/configuration.md#user-secrets)). A local install uses the keychain of the computer and needs no setting. Without either, the server keeps the key in memory until it restarts, and the widget says so.
- AssetFeed Mentions works in demo mode, with invented numbers, after any key is entered.

### Changed
- **The AssetFeed API key is no longer kept in the browser.** Any script on the page could read it there, and it stayed after a sign-out. The terminal server keeps it for your account and calls AssetFeed itself, so the widget also works in your other browsers. A key saved by an earlier version moves to the server once and is then deleted from the browser. The widget now has Replace key and Remove key. The React client does not know the new place and asks for the key again.
- Widgets of the same coin and period share one answer for about an hour, so they spend fewer AssetFeed credits. Refresh now still asks AssetFeed, at most once a minute.
- A key that AssetFeed refuses with 403 is reported as a refused key. It used to read as "unavailable".

### Fixed
- **Keys never go to a server over plain HTTP.** Adding or changing an exchange account, or saving the AssetFeed key, is refused when the server's address is `http://` on another host. Before, commands were refused only when the terminal also had an access token to protect.

## [3.66.0] - 2026-12-22

Contract 1.16.0, server 0.26.0, SolidJS client 1.13.0, MCP 2.12.0, CLI 2.11.0 (#314).

### Added
- **Signals widget.** Where daily trading rules on US stocks and indexes stand after the last US close: confirmed, waiting for confirmation, getting close or cancelled, since which day, and the history of each. With a pair such as `SPY/USDT:USDT` it shows the rules of that ticker, with any other pair all of them. It says so when the rules were never tested on real market history.
- **Signals on the chart.** Settings, Marks, Signals marks the days a rule on the pair's ticker was confirmed or cancelled, at the candle of that day's US close. The switch appears for pairs that follow a US ticker; the marks are off by default.
- Command `signals.list` (MCP `signals_list`): your agent can read the same signals. A signal is not an order: the agent proposes one, and you confirm it.
- Server setting `CONTROL_PANEL_URL` connects the source of signals ([how](docs/configuration.md#signals)). The source sees who asks and decides who may see them. Without the setting the widget is not offered. Demo mode has invented rules.

### Fixed
- **Every pair of an exchange can be found in the instrument picker.** It knew only the first 500 of each market, so `SPY/USDT:USDT` and hundreds of other futures on Bybit, Binance and OKX could not be picked (#333).

## [3.65.0] - 2026-12-22

Server 0.25.0, SolidJS client 1.12.0, types 0.21.1 (#313).

### Added
- **Live trades, order books and candles can come from Stream,** the market data feed at stream.marketmaker.cc, next to ccxt. The server owner adds it to the file named by `PROFITMAKER_REMOTE_PROVIDERS` with an API key ([how](docs/api-v2.md#stream)). It covers Bybit and Gate spot; everything else stays with ccxt.
- **You choose where live data comes from.** On a server with more than one streaming provider, Data Provider Settings has Live data provider: Automatic, or one by name. The change applies at once to every open widget, and the list of subscriptions names the provider behind each feed.
- `docker-compose.prod.yml` passes `PROFITMAKER_REMOTE_PROVIDERS` and mounts the folder `providers` for the file and its keys.

### Changed
- **After a failover the server goes back to the better provider** once it works again; it looks every minute. Before, a feed stayed on the stand-in until it was reopened.

### Fixed
- **Switching between Stream (live) and REST (polling) works at once.** Open widgets kept their old way until the page was reloaded.
- A widget that is closed and opened again while its first request is still on the way no longer ends in an error.
- A refused subscription names the request it answers, so a page with several open requests knows which one failed.

## [3.64.1] - 2026-12-22

SolidJS client 1.11.1 (#328).

### Fixed
- **Picking an account and a pair works in a widget without a group color.** The choice was dropped before, so on a new dashboard Place Order kept saying "No Trading Instrument Selected". Widgets without a color share one instrument, and the picker says so.
- **The instrument picker and the group menu open over a maximized widget,** not behind it.
- **An order your agent proposes shows over a maximized widget too,** so you do not miss that it waits for your answer.

## [3.64.0] - 2026-12-22

Contract 1.15.0, server 0.24.0, SolidJS client 1.11.0, MCP 2.11.1, CLI 2.10.1 (#323).

### Added
- **Exchange keys can live in a service of their own.** Set `EXCHANGE_KEYS_URL` and `EXCHANGE_KEYS_SECRET`, and the server takes stored keys from there. Without them nothing changes: the keys come from the auth service.
- **Where that service asks for your sign-in, the terminal says until when an order kept by our server can fire.** Place Order warns before you set a stop, a take profit or a stop loss, and names the date and time after. If the price is reached without a valid sign-in, no order is sent and the order says why.
- `sign_in_until_ts_us` on a conditional order and `features.conditional_needs_sign_in` in `/api/runtime` tell the same to agents and other clients.

### Changed
- **The server asks for exchange keys with your own session token.** The service that keeps them can check that you are signed in, instead of trusting our server's word.
- Widgets of one page that ask for the same account at the same moment share one request for its keys.
- The server keeps your sign-in, in memory only, while you have an active order it watches or an open page. That keeps private streams running after your token is renewed.

### Fixed
- An error text from the key service that repeats a secret or a token no longer reaches the page.
- Too many key requests answer "Try again in a minute" instead of a generic failure.

## [3.63.0] - 2026-12-22

Contract 1.14.0, server 0.23.0, SolidJS client 1.10.0, MCP 2.11.0, CLI 2.10.0 (#312).

### Added
- **News widget.** Headlines about the coin of the selected pair, newest first, each with a link to its source. Four general feeds sit next to it: crypto media, business press, regulators and central banks. Scroll down for older ones.
- **News on the chart.** Switch on Settings, Marks, News, and every headline about the coin is marked at the candle it was published in, on both chart engines. Point at a mark to read its headlines. The marks are off by default.
- Commands `news.search` and `news.sources` (MCP `news_search`, `news_sources`): your agent can find headlines by coin, words, source and time.
- Server settings `NEWS_WAREHOUSE_URL` and `NEWS_WAREHOUSE_TOKEN` connect the news source. Without them the widget says that news is not connected. Demo mode has invented headlines.

### Fixed
- **The NightVision chart takes its new size at once.** After you maximized or restored its window, it stayed at the old size until the next candle.
- `widgets.listTypes` names every built-in widget: Futures Stats, AssetFeed Mentions and Transfer were missing, so an agent did not know it could add them.

## [3.62.0] - 2026-12-22

Contract 1.13.0, server 0.22.1, SolidJS client 1.9.0, MCP 2.10.2 (#310).

### Added
- **Your agent in a column next to the charts.** On a local install with the [agent host](https://github.com/suenot/profitmaker-agent) running, the robot button in the header or Ctrl+` opens your own Claude Code or Codex at the right edge of the terminal. The session goes on when you close the column or reload the page, and the column keeps its width. The work area makes room for it, and widgets behind it are reached by scrolling.
- The line under the agent's terminal says what the agent sees: the widget in front, its market, the timeframe and the dates on the chart.
- Orders the agent proposes wait in the column, above its terminal, until you confirm or reject them.
- Agent settings in the column: which agents may run, whether a session only reads or also changes the terminal, whether it sees your exchange accounts, and how long its access lasts.
- `ui.getFocus` (MCP `ui_get_focus`) tells the timeframe and the visible dates of the chart in front.

### Changed
- A local server in demo mode (`PROFITMAKER_DEMO=1`) keeps the exchange keys you enter in memory and never opens the computer's keychain.
- Ctrl+` can no longer be set as a trading hotkey: it opens the agent column.

### Fixed
- **The card of a proposed order shows how it ended.** The exchange's answer was lost when it arrived: a refused order looked as if nothing had happened.
- The chart fits its window. In a low one, such as the default dashboard's, the time axis was cut off.

## [3.61.0] - 2026-12-22

Contract 1.12.0, server 0.22.0, SolidJS client 1.8.0, MCP 2.10.1 (#319).

### Added
- **Manage exchange accounts in the SolidJS client.** With a MarketMaker sign-in, the key button in the header opens Exchange accounts: add an account, rename it, make it read only, replace its keys, share it by email for reading or trading, stop sharing, and remove it. Until now this needed the React client. The panel of a local install can now rename an account and replace its keys too.
- A read-only key pair for an account, which lets the people you share it with read balances and orders without your trading keys.
- Widgets that need an exchange account and find none have an "Add an account" button.
- Commands `accounts.update`, `accounts.grants`, `accounts.share` and `accounts.revoke`; `accounts.create` and `accounts.remove` work for MarketMaker accounts too. All need trade access, so agents do not get them. `ExchangeAccount` carries `key_suffix`, `has_read_key` and `created_ts_us`.

### Changed
- Switches that are off are easier to see.

### Fixed
- **Accounts shared with you for trading show their balances and orders** when the owner has added no read-only keys. Reading them was refused, although you could trade on them.

## [3.60.1] - 2026-12-22

SolidJS client 1.7.1 (#318).

### Fixed
- **Account widgets work on a local install.** Balance, User Balances, Transfer, Leverages, Transaction History and User Trading Data asked for a MarketMaker sign-in, which a local install does not have, and hid the accounts kept in this computer's keychain.
- No cookie banner on a local install.

## [3.60.0] - 2026-12-22

Contract 1.11.0, server 0.21.0, MCP 2.10.0 (#316, part 1 of #309).

### Added
- **Agent tokens for a local install.** The agent host (`profitmaker-agent`, the next part of #309) asks the server for one token per Claude Code or Codex session, limited by the owner: reading only or also changing the terminal and proposing orders, with or without the local exchange accounts. Such a token never trades, works through commands and `/mcp` only, and ends when the session is closed, when it expires, or when the host or the server stops. An agent with a reading token is not even offered the writing tools.
- `POST /api/v2/agent/dock`: the terminal page learns where the agent host is and gets a 15-minute token for it. The page's own token, which trades, never goes to the host.
- `features.agent_dock` in `GET /api/runtime` is true while an agent host runs on this computer.

## [3.59.0] - 2026-12-21

Server 0.20.0 (#307).

### Added
- **Remote MCP at `/mcp`.** The owner's own Claude Code or another MCP client connects to the terminal by URL (Streamable HTTP) with the API's Bearer token: the API token, or a MarketMaker sign-in token on the hosted server. The tools are those of the stdio server, none that trades or touches exchange keys; each call goes through the server's own command route with the caller's token.

## [3.58.0] - 2026-12-21

Contract 1.10.0, server 0.19.0, SolidJS client 1.7.0, MCP and CLI 2.9.0 (#305, phase 1 of #190).

### Added
- **Local trading.** A local install keeps exchange keys in this computer's keychain (macOS Keychain, libsecret, Windows Credential Manager). The key button in the header opens Exchange accounts: add an account with its API key and secret, or remove it. The page then trades and reads balances, orders and positions with those keys, and conditional orders fire with them too.
- `accounts.sources`, `accounts.create` and `accounts.remove`; `ExchangeAccount.source`; runtime `features.keychain`.
- `profitmaker open` opens the local terminal as its owner: the page gets its own page token (`PROFITMAKER_PAGE_TOKEN`, written by `profitmaker setup`) in the link, never from an endpoint, so another user of the computer cannot trade. Only that token trades: the API token of the CLI and agents reads and writes the terminal, and agents still only propose orders.

### Changed
- The server resolves exchange keys through a key-source registry (`auth` for central accounts, `keychain` locally). Central accounts work as before.

## [3.57.0] - 2026-12-21

Contract 1.9.0, server 0.18.0, SolidJS client 1.6.0, MCP and CLI 2.8.0, demo exchange 0.2.0 (#275).

### Added
- **Stops, take profits and stop losses kept by the exchange.** Where the exchange can keep them itself, Place Order offers "Kept by Server | Exchange". A stop then goes out as a trigger order, and a fixed take profit and stop loss are attached to the entry; they work while our server is down. The server keeps them on any exchange and keeps trailing stops.
- `orders.place` takes `trigger_price` with `trigger_when`, and `take_profit` and `stop_loss`; `market.info` says whether the exchange can keep them (`trigger_orders`, `attached_tp_sl`). An exchange that cannot gets a NOT_SUPPORTED answer before anything is sent. Agents can propose such orders too, and the proposal card says what the exchange will keep.
- **The paper exchange runs trigger orders and attached take profit and stop loss**, so the demo account checks the whole flow without real money.
- User Trading Data shows the level a trigger order waits for.

## [3.56.0] - 2026-12-21

SolidJS client 1.5.0, server 0.17.2 (#302).

### Added
- **Conditional orders in User Trading Data:** the Orders tab lists the take profit, stop loss, trailing stop and Stop orders the server keeps for the shown accounts, with their level or trail, and cancels them.
- **Conditional orders on the DOM Ladder and the Scalper:** a tag (TP, SL, TS, STP) on the row where each fires, in the own-orders column of its side, and a count of them in the status line. A click on the cell cancels them together with your orders there.

### Changed
- **The server sends each new best price of a trailing stop to open pages** (at most every 5 s, when it saves it), so the widgets draw the level where the server has it.

### Fixed
- A conditional order canceled while the stream is reconnecting leaves the lists at once.
- The Scalper draws your own order sizes in amber in every browser. Browsers that resist fingerprinting returned a wrong color for them.

## [3.55.0] - 2026-12-21

SolidJS client 1.4.0, server 0.17.1 (#300).

### Added
- **Take profit and stop loss in Place Order:** on a market order, a take profit and a stop loss (fixed or trailing), each as a percent from the entry or a price, with where they land for a buy and a sell now. Once the entry fills, the server keeps them for what filled, in one OCO group, and fires them on any exchange, also while the terminal is closed. A level on the wrong side of the entry at the current price stops the order before it is sent. If the fill moves past a level, the entry stays filled and the form says that the protection was not set. For a trailing stop, a value in the quote currency is the distance behind the best price.
- A Stop on derivatives follows Reduce only, and its level rounds away from the price, so it never fires at once.
- A conditional order created after another order of its OCO group was placed is canceled at once.
- **Stop order type:** a buy or sell at market when the price reaches a level, kept by the server.
- **Active conditional orders** of the pair are listed in the form with Cancel, live.
- **A toast when the server fires a conditional order,** and a lasting one when the exchange refuses it.

### Fixed
- Conditional order changes reach open pages with their data. 3.54.0 sent only the id, so a page saw them only after a reload.

## [3.54.0] - 2026-12-21

Contract 1.8.0, server 0.17.0, MCP and CLI 2.7.0 (#297).

### Added
- **Conditional orders kept and fired by the server:** take profit, stop loss, trailing stop (percent or amount behind the best price) and trigger entries. They work on every exchange and fire while no page is open (`conditional.create`, `conditional.list`, `conditional.cancel`; [docs](docs/conditional-orders.md)).
  - Each order watches its symbol's ticker through the stream hub and fires once (claimed in one database statement).
  - It is placed with the owner's keys fetched server-to-server, as a market or limit order, optionally reduce-only.
  - A placed order cancels the rest of its OCO group; a failed one leaves them on guard.
  - Active orders live in the new `conditional_orders` table and are watched again after a restart.
  - Changes reach the pages as `state:changed` with the domain `conditional_order`.
- A trade path for code that has no request (`tradeQueries.placeFor`), and `StreamHub.watch` for subscribers inside the server.

## [3.53.0] - 2026-12-21

SolidJS client 1.3.0 (#295).

### Changed
- **Scalper clusters you can read at a glance:**
  - One-minute candles by default (5 minutes added).
  - A cell's bar grows with its share of the column's biggest cell, in the color of the side that traded more. The biggest cell (the point of control) is outlined.
  - Each column has a footer with the candle's volume, delta and time.
- **Compact numbers** (2.2K, 25.1K, 1.7M) in the Scalper's book and clusters. They are a setting; your own orders keep every digit.
- **Scalper book:** the best bid and ask price cells take the side's color. The spread in % shows in the gap and in the status line.

### Added
- **Size presets:** up to four order sizes one click away next to the Scalper's quantity, set in its settings.

## [3.52.1] - 2026-12-21

Server 0.16.1, SolidJS client 1.2.1; terminal themes from the catalog 0.4.0 (#293, #288).

### Fixed
- **Scalper and DOM Ladder readable in every theme.** Trade sides (bubbles, clusters, tick candles, the tape, Buy and Sell, the position, P&L) use the price up and down colors. Before, they used the order book's text color, which a theme may make neutral: Ladder made it black, and in dark mode black on dark. Book numbers keep the book text colors.
- **Themes from the catalog 0.4.0:**
  - Ladder dark has its own book and header text colors.
  - Gold and Onyx windows have a thin border.
  - Graphite light price-up green is darker, readable on white.
- **Canvas widgets get their colors without a canvas readback** (#288). Browsers that resist fingerprinting (Firefox with protection, Camoufox) answered the readback with noise, so charts, the order book and the scalper painted random colors there.
- **Buy and Sell buttons pick black or white text**, whichever reads better on the price colors in force (the blue and orange scheme used to put white on orange).
- **A refused order says why.** The exchange's own reason (OKX's per-order reason first) or the demo venue's follows the fixed message ("The request is invalid: …"), cut short and without long tokens. Before, every refusal read only "The request is invalid.".

## [3.52.0] - 2026-12-21

Contract 1.7.0, server 0.16.0, SolidJS client 1.2.0, MCP and CLI 2.6.0. What an agent needs to work beside the owner (#291, Phase 7).

### Added
- **Agents propose orders; the owner places them.** `orders.propose` (MCP `orders_propose`) shows an order on a card in the open terminal, with the agent's note and the time left. The owner places it with Confirm or drops it with Reject.
  - Confirm is `orders.confirmProposal`. It needs the terminal's trade access, as `orders.place` does, and places the order exactly once: a second Confirm from another tab is refused, and the other tabs close their card.
  - The agent can wait for the answer (`wait_s`, up to 120 s; the server keeps such a request open).
  - A proposal nobody answers lapses after 10 minutes.
  - An agent still has no trade tools.
- `ui.getFocus` (`ui_get_focus`): what the user looks at. It returns the active dashboard, the widget in front, its group (account, exchange, market, pair) and a chart's timeframe, so an agent can resolve "this chart".
- `widgets.rename` and `widgets.duplicate`.
- `ui.collapseWidget` and `ui.expandWidget`: the page computes the frame, as a click on the header does.

### Changed
- A page without trade access says "This page cannot trade" on a Confirm, instead of naming the command.

## [3.51.0] - 2026-12-21

Server 0.15.0, SolidJS client 1.1.0, CLI 2.5.0. Local mode, the first step of Phase 7 (#289).

### Added
- `bash deploy/local/install.sh` installs the terminal on your Mac for one person, on 127.0.0.1 only:
  - It builds the web client and pins a copy of the committed checkout in `~/.profitmaker/app`.
  - It generates the secrets once and starts a launchd agent.
  - It has `--dry-run`, `--no-launchd` and `--port`, needs no sudo and is safe to run again.
- In local mode (`PROFITMAKER_MODE=local`) the server:
  - listens on loopback only;
  - refuses any request whose Host is not its own loopback name, which protects against DNS rebinding;
  - serves the web client from its own origin;
  - hands the page its token at `GET /local-config`, to same-origin requests only and with no CORS.
- The web client on a loopback origin takes its token from the local server, so nobody pastes it.
- `profitmaker setup`, `doctor`, `up` and `down`. Setup creates `PROFITMAKER_HOME` with private modes and never prints a secret. Doctor checks Bun, the permissions, the pinned app, the running server and the launchd agent.

### Changed
- Without SSO on the server (local mode) the navbar has no "Login with MarketMaker" control.
- The server serves the SolidJS build (`packages/web/dist`) by default. Hashed assets are cached for good, and the page itself is always fetched fresh.

## [3.50.0] - 2026-12-21

SolidJS client 1.0.0. terminal.marketmaker.cc now serves the SolidJS client (#286, Phase 6 of #196).

### Changed
- Vercel builds `packages/web` and serves `packages/web/dist`. The root `bun dev` and `bun run build` now run the SolidJS client.
- Before the switch, the SolidJS client had every widget ported, matched the React reference in all 9 E2E scenarios and was not slower in gestures (#278). The React settings carry over (#274). The production API allows CORS for terminal.marketmaker.cc and answers the v2 stream.
- README: the stack, the structure and the scripts describe the SolidJS client.

### Deprecated
- The React client (`packages/client`, `bun dev:react`, `bun run build:react`) stays for one release as a rollback, then goes in 4.0.0 with the v1 routes and the React API of the SDK. To roll back, revert `vercel.json`.

## [3.49.0] - 2026-12-21

Server 0.14.0, module SDK 2.1.0. This release closes #280.

### Changed
- The ListingAPIs module (profitmaker-module-listing 0.3.0) now works in the SolidJS terminal. It is built with module SDK 2 and Solid 2, has no React and loads as a 67 KB bundle. The settings panel no longer reconnects the live stream when a setting changes. Alerts use `ctx.notify` and `ctx.reveal`. It needs terminal API 2.0.0, so the React client keeps 0.2.x until the cutover.
- The module template (profitmaker-module-example 0.2.0) is now an SDK 2 widget in plain DOM. Its README and AGENTS.md explain how to build it and check it in the SolidJS terminal.
- The server installs a module whose `minTerminalApi` admits either API this release implements: 1.0.0 (backend context and React widgets) or 2.0.0 (SDK 2 widgets). The SDK exports the list as `TERMINAL_API_VERSIONS`.

## [3.48.0] - 2026-12-21

SolidJS client 0.25.0, module SDK 2.0.0 (#280, #207).

### Added
- Module SDK 2: framework-free module widgets for the SolidJS terminal (`@profitmaker/module-sdk/v2`). A widget is `mount(el, ctx)`. Its context gives the config, the group, the command catalog, shared market data, the module's backend and the theme.
- Each group change passes the module an `AbortSignal`, so an answer for the previous symbol never shows under the new one. This is the acceptance test from #207.
- `@profitmaker/module-sdk/solid` has helpers for widgets written in Solid 2.
- The SolidJS terminal loads module widgets after the sign-in and lists them in the add menu under Modules. It does not load SDK 1 (React) bundles or ranges that exclude 2.0.0, and the Module Store shows why.
- docs/modules.md has the SDK 2 reference and a guide to moving a module from SDK 1.

### Security
- Modules cannot place orders or move funds: the context refuses trade commands. A module's backend calls carry the user's sign-in, but the module code never sees the token.

## [3.47.1] - 2026-12-21

SolidJS client 0.24.1.

### Fixed
- Resizing a Chart window by a corner drops fewer frames. The chart now updates once per frame instead of twice and a frame late. About a quarter of React's slow frames remain (#278).

### Changed
- `bun run e2e -- perf` also resizes an Order Book. docs/port-solid/perf.md has the numbers with every widget ported.

## [3.47.0] - 2026-12-21

SolidJS client 0.24.0.

### Fixed
- Some React widget settings were lost on the switch to the SolidJS client: chart indicators, Place Order defaults, and the User Trading Data and User Balances settings. This hit a signed-in user whose dashboards were already on the server, because the server's copy won and the local move never reached it. After the first load, the SolidJS client now writes those settings to the server widgets, once per user. It only adds a key that the server config does not have yet (#274).

## [3.46.0] - 2026-12-21

SolidJS client 0.23.0. The Order Book is redone (#273).

### Changed
- The Order Book takes the tick and lot from the instrument's trading rules. Price grouping now offers 0.01, 0.02, 0.05… for BTC/USDT, where it offered 1, 2, 5…. Sizes show the lot's decimals.
- The levels fill the window, so the best ask and bid are always next to the middle line. The Depth setting is gone.
- Depth bars show in every style, including the default Rows style.
- One middle line shows the mid price and the spread in price and basis points.
- Prices have thousands separators.

### Added
- A bar under the Order Book compares the bid and ask size shown.
- In a coloured group, clicking a level of the Order Book puts that price, rounded to the tick, into the group's Place Order as a limit order. The keyboard works too (Tab, then Enter). A price of another pair is ignored.

## [3.45.0] - 2026-12-21

SolidJS client 0.22.0. Every built-in widget now runs in the SolidJS client.

### Added
- Module Store in the SolidJS client, with three tabs:
  - Built-in: switch built-in widgets off for yourself.
  - Installed: show or hide installed modules for yourself. An operator can enable or disable a module for everyone, upgrade it, or uninstall it after a confirmation.
  - Browse: search npm and install a module after a warning that its code runs on the server.
- API & Agents in the SolidJS client: drive the terminal through REST, the CLI or MCP.
  - The REST route is the v2 command route.
  - The snippets use this page's server.
  - The command reference comes from the server's own catalog. If the server cannot be read, it uses the catalog this page was built with and says so.
  - The command reference can be filtered, and it marks trade commands as terminal only.

### Fixed
- A switch that is on now shows its knob in dark themes. The knob used to be white on a white brand colour.

## [3.44.0] - 2026-12-21

SolidJS client 0.21.0.

### Added
- Data Provider Settings in the SolidJS client: choose the stream or REST polling, set the REST intervals, and see every open subscription with its transport and state.
- Data Provider Setup: shows the server the page uses and its providers with their health, and changes the server with a tested address and token. The React widget built CCXT providers in the browser. The server now decides which provider serves each request.
- Data Provider Debug, in dev builds: lists the subscriptions and reconnects the stream.

## [3.43.0] - 2026-12-21

SolidJS client 0.20.0 on contract 1.6.0.

### Added
- Leverages in the SolidJS client: the leverage bounds and settings of every derivatives pair of an account, with a search and a count per leverage group. You can set one pair at once, or all pairs shown to a number or to each pair's maximum after a confirmation, with progress and a Stop.
- Transfer in the SolidJS client: move funds between two wallets of an account after a confirmation. Both wallets and every portfolio total are then read again. An account that can only read gets a note instead of the controls.

## [3.42.0] - 2026-12-21

Contract 1.6.0; server 0.13.0, types 0.12.0, MCP 2.5.0, CLI 2.4.0.

### Added
- API v2 reads leverage and transfer data of a central account: `account.leverageMarkets` (the leverage bounds per derivatives pair), `account.leverages` (the leverage set per pair), `account.transferWallets` and `account.transferBalances` (wallets funds can move between, and the free amounts of one). They are available through HTTP, MCP and CLI.
- Two trade commands, which need an SSO sign-in in the terminal: `account.setLeverage` sets up to 20 pairs one after another, to a number or to each pair's published maximum. `account.transfer` moves funds between two wallets of the account, after checking both wallet names against the exchange's list. They carry the logic of the v1 routes that the React client used, so the SolidJS Leverages and Transfer widgets can follow.

## [3.41.0] - 2026-12-21

SolidJS client 0.19.0.

### Added
- Deals in the SolidJS client. Import from accounts makes a deal of each round trip of a symbol: the position leaves zero and comes back. A deal still holding goes on with later fills. The P&L is counted after fees, per quote currency, and realized at the average entry price while a deal is open. The React widget put every fill of a symbol into one deal for good, so its total read as a loss while a position was open.
- Add Trades picks fills from the account, and delete asks once more.

### Changed
- The deals kept in the browser move to version 2: fills with µs times, the account and the wallet. React deals and version 1 move once on load.

## [3.40.0] - 2026-12-21

SolidJS client 0.18.0.

### Added
- User Balances in the SolidJS client: every balance of every account in its spot, derivatives and funding wallets, as a sortable table, a section per account, or a pie by asset, with a search and a total. It shares the portfolio with Balance, so both show the same total. The React widget listed each spot balance twice and showed twice the real total.
- User Trading Data in the SolidJS client: fills, open positions and orders on three tabs, in the spot and derivatives wallets of each account, each row named by its account and wallet. An open order of an account that may trade can be canceled from its row. The React widget named every account "Unknown" and missed futures fills and orders.
- The React settings of both widgets move into their widget config on the first start.

## [3.39.0] - 2026-12-21

SolidJS client 0.17.0 on contract 1.5.0.

### Added
- Transaction History in the SolidJS client: the deposits, withdrawals, transfers, trades, fees and funding of every exchange account, newest first and grouped by day, with a search. Each movement names its account and wallet; the React widget showed the account id and read only the spot ledger, one account at a time, and dropped a failed account without a word.
- Place Order: a time in force for limit orders (GTC, IOC or FOK) beside Post only, opening on the default from the settings, which the React setting moves into. An IOC or FOK order that could not fill says why.

### Changed
- Balance counts the funding wallet. The React client never did, and on the demo stack the total grows by the 1,000 USDT moved there: $55,063.10. An exchange that answers the funding read with its spot wallet is still counted once.

## [3.38.0] - 2026-12-21

Contract 1.5.0; server 0.12.0, types 0.11.0, MCP 2.4.0, CLI 2.3.0.

### Added
- API v2: `account.ledger` (`GET /api/v2/account/ledger`, MCP tool `account_ledger`, CLI `account ledger`) lists the balance movements of a central account, oldest first: deposits, withdrawals, transfers, trades, fees and funding, with the balance after each where the exchange reports it. It filters by wallet, currency, start time and count. Transaction History in the SolidJS client will read it.
- `orders.place` takes a `time_in_force`: GTC (the default), IOC or FOK.

### Fixed
- `account.balances` reads the wallet it is asked for. Until now the server called the exchange without it, so `wallet=funding` returned the spot wallet labelled funding. The wallet goes to the exchange as ccxt's `type`. The demo paper account answers its spot, funding and futures wallets and refuses others.

## [3.37.0] - 2026-12-21

### Added
- SolidJS client: the Balance widget (#255). It shows the total USD value of every exchange account, the number of assets and accounts, an allocation donut and a table whose rows open into the accounts and wallets that hold each asset. Coins are valued at the bid of a listed USD market of their exchange, stablecoins 1:1, and priced again every minute. Coin logos come from logos.marketmaker.cc. A setting hides assets worth less than a threshold.
- SolidJS client: the balance footer in the bottom-left corner, next to the version label. It shows the total and today's change against yesterday's last hourly snapshot.
- SolidJS client: one portfolio for the whole app (`src/portfolio`), shared by the widget and the footer. Balances are read on demand, never polled.

### Fixed
- Balance and the balance footer, against the React client (parity fixes 66 to 71):
  - The total no longer counts the spot wallet twice. React read the "trading" and "funding" wallets, and both reads returned the spot wallet, so on the demo stack it showed $98,433.81 for a spot wallet worth $49,216.90.
  - The derivatives wallet is counted. A unified account, whose spot and derivatives reads return the same wallet, is counted once.
  - Today's change starts from the SolidJS client's own snapshots, since the React snapshots hold the doubled total.
  - The settings placeholder ("coming soon") is replaced by the dust threshold.
  - At the default size the table shows next to the donut; React's donut filled the widget.
  - Stablecoins pegged to the euro, pound, yen and other currencies are priced through their USD market instead of 1:1 (parity fix 72).
  - The portfolio belongs to one identity: after a switch it shows no accounts or balances of the previous user, and the footer stores snapshots only under the owner of the data. A snapshot waits until every wallet is read and every price is taken, and until the day's history is loaded. A failed refresh keeps the last balances and says so.

## [3.36.0] - 2026-12-21

### Added
- SolidJS client: Place Order (#253). It places a market or limit order for the group's own account and instrument. Where the exchange reports steps (`market.info`), the amount goes on the lot grid and the price on the tick grid before sending: the amount rounds down, a buy price down and a sell price up. The minimums, the price limits and the funds are checked on the order as it will be sent, per side. A venue with significant-digit precision reports no steps; its values go out as typed and ccxt rounds them on the server. Beside the fields are the order value, a fee at an assumed 0.1%, the free balances and the largest buy; a click on Holdings or Max buy puts it into the amount, a click on the last price into the limit price. Post only and reduce only are set per order. Each submit goes out once, with its own idempotency key, and the exchange's answer stays above Buy and Sell. Without an account and instrument the form lists what the group lacks, as in React.
- SolidJS client: the first start moves the React Place Order settings (`order-form-widget-store`) into each widget's config, next to the chart indicators.

### Fixed
- Place Order, against the React client (parity fixes 3 and 59 to 65):
  - The form opens without errors. A field shows its error once it was edited, and Buy and Sell show every error of the form. React opened with a red "Amount must be greater than 0".
  - Only Market and Limit are offered, the order types the contract carries. React's Stop tab sent an order type most exchanges do not know and the demo account refuses, and its attached stop loss and take profit went out at the full size before the entry was known to have filled. Trigger orders and a time in force come back with a contract change.
  - A sell on a derivatives market is no longer refused for want of the base currency. Amounts there are contracts, valued with the contract size, and margin is the exchange's to check.
  - Exchange steps above 1 (a 5-dollar tick, a 10-contract lot) apply. React took them for digit counts and sent such orders off the grid.
  - A buy is refused only when the balance does not cover the order itself. A balance short of the fee at the assumed rate is a warning, since the real rate may still be covered.
  - The confirmation is part of the form and shows the order as it will be sent; an edit withdraws it. React used the browser's blocking dialog.
  - Post only and reduce only are switches in the form; reduce only goes out on derivatives only. React kept them as settings defaults and sent reduce only on spot too.
  - Prices and amounts show with the instrument's decimals (88,385.12 USDT where React showed 88.39K), and the largest buy and the holdings show together.
  - Rounding onto the grid keeps a remainder finer than its working precision, so a floor never rounds up (0.0000000199999 floors to 0.00000001). A limit price that rounds to 0 or past a price limit is refused before it goes out; the price limits apply to the price each side sends, not the one typed.
  - A confirmation is withdrawn when the post only or reduce only switch, the account or the instrument changes. An order the exchange canceled after a partial fill reports the part that traded. An entry typed while an order is in flight is kept when that order succeeds.

## [3.35.0] - 2026-12-20

### Added
- SolidJS client: the Scalper (#251). Clusters, tick candles, bubbles, the book and the tape of one instrument draw on one price axis, so a price sits at the same height in every pane. A click on the book's bid side places a limit buy on that row, a click on the ask side a limit sell, and a click on your own size cancels those orders. The digit keys 1 to 5 show and hide the panes. Drag a pane's chip in the toolbar to move it, or the line between two panes to resize them. The shared trading hotkeys work while the Scalper has focus. The bottom bar shows the position and today's P&L, built from the account's fills. Orders go to the group's own account only. Without one, the Scalper shows the market and a trade click says what is missing.
- SolidJS client: the DataClient reads an account's own fills (`type: 'myTrades'`, `since_us`) every 10 s and at once after an own order. Each read goes on from the newest fill held, and a full page is followed by the next one at once.

### Changed
- The DOM Ladder and the Scalper share one price grid with its wheel (`dom/grid.ts`) and one set of trade actions (`dom/actions.ts`).
- SolidJS client: the digit keys 1 to 5 are reserved for the Scalper's panes and cannot be bound as trading keys. The React client reserved Ctrl or Cmd with a digit, which browsers keep for switching tabs. A saved trading key that is now reserved is dropped when the bindings load, so the editor shows that action without a key instead of a key that would toggle a pane.

### Fixed
- Scalper, against the React client (parity fixes 47 to 58):
  - A click places its order at the price of the row clicked. React sent the unrounded price under the cursor, which can be off the tick.
  - The side of an order comes from where the click is, not from the middle of the screen. In React, after a pan, a click under the bid could send a sell limit below the market.
  - Asks group up, so the best ask never shares a row with the best bid.
  - The axis sits on whole rows and steps. The wheel no longer zooms the page, and Shift+wheel works on macOS.
  - The step list has no 1.5×, 3× or 7× the tick, which put rows between valid prices.
  - Pane keys work in Chrome.
  - The layout, aggregation and quantity survive a reload.
  - Prices keep the decimals they came with.
  - The panes take the theme colors.
  - P&L:
    - It counts fees in the quote currency and names fees paid in other currencies.
    - It no longer realizes against a position that does not exist, when a fill closes a position opened before the day.
    - It applies the contract size.
    - It reads every fill of the day, and shows them only once all pages are in.
    - Today's total counts what the day opened and closed, plus what it opened and still holds, valued at the last print. The exchange's open P&L of an older position is shown in the Position section and kept out of the total.
    - A fill against a position closes what the day opened first, then the older position.
    - The size before the day is settled once, from a position read and a fills read that started after it, with no fill near the position read. Until then the P&L waits, so reads that run apart cannot shift it.
    - Without a price for what the day still holds, the total is not shown, instead of counting that part as zero.
    - Inverse contracts (settled in the base coin) show no P&L. A derivative whose contract size neither a fill nor the position reports shows none either: the size is not assumed to be one, and an open P&L the exchange does not report is not derived then.
    - The settlement currency of a dated future drops its expiry suffix (USDT of BTC/USDT:USDT-261226).
    - With the browser's time zone, the day starts at its calendar midnight, also on a daylight-saving day.
  - Tick candles no longer shift by one print on every trade, and the tape lists prints.
  - Order entry appears once, in the toolbar.
  - On a narrow book pane, the own-size columns shrink, so both sides stay clickable.
- DOM Ladder and Scalper: a recenter key other than Shift alone no longer also triggers the browser's action. Ctrl+1, for example, also switched tabs.

## [3.34.0] - 2026-12-20

### Changed
- React client: themes come from the themes catalog (themes.marketmaker.cc), as in the SolidJS client (#249). At build, `packages/client/vite/themesPlugin.ts` writes the palette blocks of `index.css` from the catalog's terminal themes, with hex turned into HSL channels for Tailwind. It also writes the preset list (`virtual:pm-react-themes`) and the palette ids of the pre-paint script. The eight hand-written palettes are gone. Saved choices keep working: the presets keep their ids. A theme added to the catalog appears in both clients with the next build. Every block declares every variable: one the catalog leaves out is `initial`, so no value leaks from Graphite (which also styles `:root`) into another theme or a preview card. All nine React E2E scenarios still match the reference. The eight presets render pixel for pixel as before on the default dashboard.
- The text on primary buttons takes the ink the catalog computes for contrast. Graphite and Gold move by a few shades: near black or white instead of the page background.
- The SolidJS build plugin exports its catalog loader (`catalogLoader`), which the React plugin reuses with the same offline copy.

### Added
- React client: Gold light and Dusk light, the catalog's light variants of those themes.

## [3.33.0] - 2026-12-20

### Added
- SolidJS client: the DOM Ladder (#247). A fixed price grid with the book, your own working orders and the prints of the last two minutes per row; a click on a bid or ask cell places a limit order there, a click on your own size cancels those orders; Buy and Sell at market, Cancel all, the follow modes and the shared trading hotkeys, whose editor is in its settings. Orders go through the API v2 trade commands to the group's own account only; without an account the ladder shows the market and a trade click says what is missing.
- SolidJS client: cancel all and flatten (`trading/flatten.ts`), the emergency key of the DOM Ladder and Scalper: one cancel-all call, then the close size read back from the account until three snapshots agree, a reduce-only market order, and the position read until it is flat. On spot it only cancels, and reports orders the exchange did not cancel.
- Widget bodies get the trading hotkeys and `notify` in their environment, and an account handle helper (`widgets/account.ts`).

### Fixed
- SolidJS client: an account poll whose entry was released and opened again under the same key (a group switched away and back while a read was pending) no longer keeps polling next to the new one.
- DOM Ladder, against the React client (parity fixes 38 to 46): rows sit on multiples of the instrument tick with an automatic grouping instead of the smallest gap between levels (prices such as 88406.2 on a step of 1.8); bids group down and asks up, so a bid never shows above the best ask; own orders can be canceled per row; Cancel all is one server call that also catches orders placed since the last snapshot; Ctrl+wheel no longer zooms the page and a trackpad no longer runs through all steps at once; quantity, step and row height survive a reload; theme book colors; the emergency key on spot reports its cancel instead of a failure; small sizes keep two significant digits. The volume column keeps its own prints of the window, so a busy market is not cut at the 1000 prints of the shared tape, and a price lands on its own row even where float noise moves the price-to-step ratio off a whole number.

## [3.32.0] - 2026-12-20

### Added
- Trading in API v2 (#245, contract 1.4.0): the commands `orders.place` (limit or market, buy or sell, amount, price, reduce-only, post-only, client order id), `orders.cancel` and `orders.cancelAll` (the open orders of a symbol), with `trade` access, at `POST /api/v2/commands/:name` and over the stream. Providers place and cancel through their account (`AccountApi.placeOrder`, `cancelOrder`; the ccxt adapter and the demo venue's paper accounts).
- SolidJS client: `trading/orders.ts` places and cancels through the bus and reads the account's own orders and positions again at once; the DataClient polls own orders and positions of one symbol every 2 s while a widget shows them (`type: 'positions'`, `symbol`, `refreshAccount`). DOM Ladder, Scalper and Place Order build on it next.

### Security
- Only an SSO token (the sign-in of a terminal page) carries the trade grant; an `API_TOKEN` or a local session cannot trade, and the MCP server lists no trade tools. The account keys of an order are fetched with trade access, so a read-only account or share is refused.
- An order goes to one provider only (`MarketRegistry.callOnce`): it is never retried on another, where a timeout that hid a success would repeat it.

## [3.31.0] - 2026-12-20

### Added
- AssetFeed Mentions in the SolidJS client (#243): how often the group's coin is talked about and how bullish the talk is, from the AssetFeed API with the user's own key through the server's CORS proxy, once an hour and on demand. A key saved in the React client keeps working. E2E `widgets/assetfeedMentions.png` matches the React reference except the redrawn title icon (documented region `lucide-icon`).
- The command bus can call an outside API through the server's CORS proxy (`bus.proxy`), reading the upstream status as it is (`requestAny` in `server/http.ts`).

### Changed
- AssetFeed Mentions takes the price colors for Bullish and Bearish (parity fix 32), shows its update time in the terminal's zone (parity fix 33), asks for a pair instead of showing BTC (parity fix 34) and keeps its 7/30/90-day window per widget (parity fix 35).

### Fixed
- A bare BUSD, FDUSD or TUSD symbol stays whole for AssetFeed instead of becoming B, FD or T (parity fix 36).

### Security
- The AssetFeed key goes only where the access token may go: https, a loopback server or the page's own origin, never plain HTTP to another host (parity fix 37). A response body that breaks while being read is a network failure, not an empty answer.

## [3.30.0] - 2026-12-20

### Added
- Footprint in the SolidJS client (#241): the cluster chart built from the live trade tape, with candles of 5 s to 5 min, a price step read off the traded range (×1 to ×10), bid and ask volume per level or a volume profile, diagonal imbalances, the point of control and a delta row. With the React numbers and colors its canvas matched the React reference pixel for pixel in E2E.
- Heatmap in the SolidJS client: the order book sampled every 250 ms to 2 s into the widget's own history (240 slices of the top 40 levels per side), drawn with the mid price, trades on top and an optional live depth histogram; side, heat or mono colors.
- E2E: the footprint canvas is a documented region (`footprint-canvas`); its toolbar and footer are still compared.

### Changed
- The footprint prints volumes with the digits they carry; the React chart printed every volume with no decimals, so a crypto tape read 0 everywhere (parity fix 24).
- Footprint and Heatmap draw in the terminal's price colors, so "Red up" and the colorblind colors apply (parity fix 25); the footprint time axis follows the terminal's zone (parity fix 26).
- Their toolbar settings live in the widget config instead of memory (parity fix 27), and with no instrument in the group they ask for one instead of showing binance BTC/USDT (parity fix 28).
- The DataClient reads 500 trades of history when a tape starts, as the React client does (it read 100), so the footprint opens with the same tape.

### Fixed
- The NightVision chart stops updating once it is closed: a late update could throw "this.comp.getChart is not a function" (seen once in E2E).
- The DataClient merges trade history that answers after live prints in time order and keeps the newest prints; before, late history went after them and could push them out.
- The footprint step of a flat sub-cent tape is 0.05% of its price, not at least 0.0005, which turned every level into 0 (parity fix 29); imbalances are found on float steps too (parity fix 30).
- The heatmap keeps every print of the tape, also when more than the shared tape holds arrive between two slow samples (parity fix 31).

## [3.29.0] - 2026-12-20

### Added
- Futures Stats in the SolidJS client (#239): mark and index price with the basis, the funding rate with its yearly rate, the countdown to the next funding, open interest and 24h volume of the pair's perpetual or dated future, read through the `market.futuresStats` command every 15 s. With the React colors it matched the React reference pixel for pixel in E2E.
- Exchanges, Markets and Pairs diagnostics in the SolidJS client (dev builds only, as in React; a production build draws a saved one as a placeholder): the server's providers, the exchanges it serves, their markets and symbols, with search over the pairs. A click writes the exchange, market or pair into the active group. A failed list says so and offers a retry.
- E2E: the signed values of Futures Stats are a documented region (`price-colors`), so the rest of its shot is still compared.

### Changed
- Futures Stats colors its signed values with the terminal's price colors, so "Red up" and the colorblind colors apply; the React widget used fixed green and red (parity fix 18).
- Futures Stats gives the next funding time and the expiry date in the terminal's time zone on a 24-hour clock; the React widget used the browser's zone (parity fix 19).
- The diagnostics list what the server serves; the React ones showed fixed lists of 6 or 16 exchanges for a provider of any exchange (parity fix 20).

### Fixed
- Pairs keeps the list of the market picked last when an older answer comes late (parity fix 21).
- The diagnostics never pair an account with another exchange's market: the picked account is written only on its own exchange, and a group's account that trades elsewhere is cleared (parity fix 22).
- Pairs moves to a market the exchange offers when an account brings another exchange (parity fix 23).

## [3.28.0] - 2026-12-20

### Added
- Chart in the SolidJS client (#237): candles with volume, the timeframe switch in the corner, indicators SMA 20, EMA 50, Bollinger 20/2, RSI 14 and MACD 12/26/9, and older candles loaded while scrolling left. With the React colors its NightVision drawing matched the React reference pixel for pixel in E2E.
- TradingView Lightweight Charts as a second chart engine, chosen in the chart settings (NightVision stays the default). It draws the same candles, volume and indicators, with a legend of the values under the cursor. Each engine loads on first use.
- DataClient `loadEarlier()` on a candles handle: one more page of history before the oldest candle, shared by the widgets on the same key, up to 10 000 candles.
- E2E: content that differs from the React client on purpose can carry `data-pm-differs="<id>"`; its box is painted over only when `e2e/web-differences.json` documents the id under `regions`, so the rest of the shot is still compared.

### Changed
- The chart draws in the colors of the terminal theme and of the price colors setting, and redraws when they change; the React chart is black with fixed green and red (parity fix 15).
- Chart settings are kept: timeframe, engine and indicators live in the widget config. The React chart lost its timeframe on reload and kept indicators in one browser; those indicators move into the config with the dashboards (parity fix 16).
- The chart's time axis follows the terminal's time zone; the React chart is always UTC (parity fix 17).
- The chart settings show where the data comes from instead of exchange, market and pair fields and a Connect button: the instrument comes from the window's group, and the subscription opens and closes with the widget.

### Fixed
- The default dashboard opens with no console errors from the chart (parity fix 4).

## [3.27.0] - 2026-12-20

### Added
- SolidJS client, Phase 4 begins (#235): widget bodies load on first use, one build chunk per widget; a widget's settings live in its `config` (saved on the server, live in other tabs and for MCP `set_widget_settings`) and open in the settings drawer; books and tapes take their look (classic rows, depth bars or ladder; row height) from the terminal theme, with a per-widget override.
- Order Book in the SolidJS client: asks above the spread and bids below, total or cumulative column, price grouping by the instrument's tick, the depth chart view (SVG) and the Book/Depth switch in the header. E2E `widgets/orderbook.png` matches the React reference.
- Trades in the SolidJS client: the public tape with filters, sort, merge of prints that follow each other at one price and side, a row cap, large prints emphasized (and a blip for a large print that just arrived, when asked), auto-scroll, optional header and statistics. Only the visible rows are drawn.
- E2E `settings` passes on the SolidJS client: the drawer matches the React one; the content of widgets not ported yet is painted over on both sides.

### Changed
- Order Book and Trades settings are kept: they live in the widget config instead of memory, where the React client lost them on reload (parity fix 9).
- The trade tape shows times in the terminal's time zone with the precision the source measured, and sizes with two significant digits under 1; the React tape showed the browser's 12-hour local time and printed sizes under 0.005 as 0.00 (parity fix 10).
- The classic order book and tape follow the price colors setting ("Red up", colorblind); with the default setting they draw the same colors as before (parity fix 11).
- An order book whose group names no instrument asks for one; the React book showed binance BTC/USDT anyway (parity fix 14).
- The settings drawers say where the data comes from (instrument, stream or REST, provider) instead of a Connect button: the subscription opens and closes with the widget.

### Fixed
- Order book prices no longer gain a third decimal from floating point noise in the gap between two levels (88393.330; parity fix 12).
- The depth chart's amount axis prints 120 as 120, not 12 (parity fix 13).
- Two widget settings changed in a row both stay: an older server answer no longer puts back the first config while the second is on its way (the bus keeps the config this page wrote until the server answers it, as it already did for frames).

## [3.26.0] - 2026-12-20

### Added
- API v2: `accounts.list` (catalog command, MCP tool `accounts_list`, CLI) and `GET /api/v2/account/list` list the caller's central exchange accounts, own and shared: id, exchange, name, read-only, access level. Never key material; empty without an SSO sign-in. Contract 1.3.0 (`ExchangeAccount`).
- SolidJS client (#233): the group menu and the instrument picker in the widget header. The menu lists the groups with their colors and instruments, puts the widget in a group and clears a configured group; the picker searches account, exchange, market and pair, keeps the current choice on top, clears it, and works from the keyboard (arrows, Enter, Escape). E2E `groups` passes on the SolidJS client.

### Changed
- The group menu names a group's account (for example "Paper Binance"); the React client showed its id (parity fix 2).
- The instrument picker reads the symbols of spot, margin and futures from API v2, each under its own market; the React picker listed perpetual and dated futures symbols under spot on the demo data, where picking one made a spot group with a futures symbol (parity fix 8).

## [3.25.0] - 2026-12-20

### Added
- Widget windows in the SolidJS client (`packages/web`, #231), on `@profitmaker/wm-core` like the React client: drag by the header, resize from eight handles, snapping to the work area and to other widgets, collapse into the bottom strip and expand from it, maximize and restore, rename on double click (Enter or leaving the field saves, an empty title resets, Escape cancels), the title hidden when the group has a full instrument, the header buttons, an error boundary per widget and a placeholder for an unknown widget type. Right click on a widget opens the add-widget menu, as on the work area. Widget bodies come with the widgets (Phase 4).
- A new browser starts with the React client's default dashboard (Balance, Place Order, Chart, Transaction History) and groups (the transparent group with a public instrument and seven colors); an empty server gets them once.
- E2E for the SolidJS client: `bun run e2e -- --client web` builds and runs it against the React reference. Content it has not ported yet is painted over in both images; deliberate differences are listed in `e2e/web-differences.json`; z-index is compared as stacking order. It passes `default`, `drag-snap`, `resize`, `collapse`, `rename` and `context-menu`.
- `bun run e2e -- perf`: window gestures on both clients side by side, with frame intervals and DOM writes (`docs/port-solid/perf.md`).

### Changed
- Window gestures in the SolidJS client follow the pointer once per animation frame: a drag changes only the window's `transform`, and the store and the server get the frame once, when the pointer goes up. The backdrop blur is off while a window moves. On the perf scenario a drag keeps the 120 Hz frame rate (p95 9 ms) where the React client misses frames (p95 17 ms).
- The SolidJS client draws text without forced grayscale smoothing and with the system UI font of the default palette, as the React client does (themes catalog 0.3.1).

### Fixed
- SolidJS client: a widget raised by a click could drop back under the others when a command about it (a rename right after the click) was answered before the batched frame reached the server. Answers and events now keep the frames the server has not confirmed yet, and an update that carries a frame replaces an older one still on its way.
- SolidJS client: collapsing a maximized widget leaves full screen (the React client kept an empty full-screen frame without a restore button); a hidden widget gets no chip in the collapsed strip.
- SolidJS client: the first import of the local workspace into an empty server goes on after an interruption (groups already on the server are matched by name), and a window moved during the import keeps its place on the server.

## [3.24.0] - 2026-12-20

### Fixed
- Widgets stay inside the work area (#229). Drag and resize measured their bounds from the browser window while widgets sit under the tab bar, so a widget dragged down went past the bottom of the window by the height of the tab bar (49 px). Both clients now use the work area; the window rules live in `@profitmaker/wm-core` 0.2.0.
- Other widgets no longer snap to a collapsed widget (#229). A collapsed widget is parked at the bottom of the window, under the collapsed zone, and its invisible slot attracted widgets dragged near it.

## [3.23.0] - 2026-12-19

### Added
- The terminal shell in the SolidJS client (`packages/web`, #227): the server gate (connecting screen, connection form, backend-down and access-token banners), the top bar with the animated logo, dashboard tabs (switch, rename on double click, close, add, the URL hash follows the tab), notifications (toasts and the history panel), the appearance menu and panel and the sign-in chip, the work area with the add-widget menu on right click, and the status bar with the clock in the chosen time zone, the connection pill and the time zone toggle. The right-click hint and the cookie banner keep their answers in the browser state. Widgets show as frames at their saved place until the window manager (Phase 3) and the widgets (Phase 4) are ported.
- Trading hotkeys handler for the DOM Ladder and Scalper ports (ignores typing and auto-repeat).

### Changed
- Terminal themes come from the themes catalog (themes.marketmaker.cc 0.3.0, kind `terminal`): Graphite (the default), Onyx, Gold, Dusk and Ladder, with their extra colors and window chrome. The build bundles them, so the page paints without the catalog's origin. Gold and Dusk now have light palettes; a saved React palette maps to its catalog theme.
- Parity fix 1 is complete: the add menu reads the Module Store off-lists from the saved copy of the user's settings on the first render, for the identity that saved them.
- Panels load on first open, so the dialog library is not part of the first load (about 85 kB gzip of JavaScript).
- The cookie banner remembers Decline too; the React client asked again on every load.
- Works from the keyboard: dashboard tabs (arrows, Enter, F2 to rename), the Diagnostics submenu (Enter, arrows) and the appearance choices (arrow keys); the appearance panel takes focus when it opens and gives it back when it closes.
- The add menu fits the window and scrolls; opening the Module Store or API & Agents shows a hidden or collapsed one again instead of only raising it.
- Notification day headings use the time zone of the status bar clock and move on at midnight.
- The connection form saves the values it tested, never sends the access token over plain HTTP to another host, and reconnects the live stream to the saved server.
- A link to a dashboard (`#dashboard/<id>`) opened before the server's state loads waits for it instead of falling back to the last tab.

## [3.22.0] - 2026-12-19

### Added
- Data client in the SolidJS client (`packages/web`, #225): market data for the widgets from the server only. Widgets that ask for the same instrument and data type share one stream subscription, which ends when the last one leaves. Messages change the data in place (sorted book sides, a ring of trades, candles merged by open time) and the screen updates at most once per frame, so a burst of messages costs one render. Order book deltas are checked by sequence number and a gap asks the server for a fresh snapshot.
- The fallback of the React client, kept: after the stream's quick retries (1, 2 and 4 s) the widgets poll REST v2 at the old intervals and say so; the stream keeps trying every 60 s and the widgets go back to it. Trade and candle history comes over REST when a widget starts; account balances and orders are polled over REST v2.
- Time display helpers: µs by default, ms on request, never more digits than the source measured, in the chosen time zone.

## [3.21.0] - 2026-12-19

### Added
- The SolidJS client (`packages/web`, #223) is a live mirror of the user's state on the server, as the React client is, on API v2 only. When its stream signs in it loads dashboards, groups and settings (the server wins) and gives an empty server the local workspace once. Every change it makes shows at once and goes to the server as a catalog command, over the stream or HTTP, in order per item; items it creates take the server's id when the server answers, and widget frames go in one batch. Changes from other pages, MCP and the CLI arrive live; it skips its own echo and stale events. It carries out the commands an agent sends to the page (`ui.getState`, `dashboards.setActive`, `ui.bringWidgetToFront`, `ui.setWidgetSettings`).
- One stream socket per page: it signs in after `hello`, comes back after 1, 2 and 4 s and then every 60 s, waits for a new token after the server refuses one, and opens a new socket when the token changes (another identity, a refresh, a sign out).
- Ecosystem sign-in in the SolidJS client: several identities with one active, kept in the React client's localStorage key so a rollback keeps them, refreshed at start from the shared auth.marketmaker.cc cookie.

### Security
- The SolidJS client sends its access token only over https, to a loopback server or to its own origin, on HTTP and on the stream.

## [3.20.1] - 2026-12-19

### Fixed
- The server image did not build: its Dockerfile lists every workspace `package.json` before `bun install --frozen-lockfile`, and `packages/web` was missing from the list. CI now builds the image's install stage on every pull request, so a new package cannot break the deploy again.

## [3.20.0] - 2026-12-19

### Added
- `packages/web` (#220): the start of the SolidJS 2 client that replaces the React client after the cutover (#196). It builds on Vite 8 with Solid 2 and Tailwind 4, reads `GET /api/runtime` first and asks for a reload when the server's contract major differs, shows the release in its footer, and imports contract types only, so zod stays out of its 33 kB (gzip) bundle. For now it is a preview page with the tabs and widget frames of the saved state; the terminal shell comes later in Phase 2.
- Browser state in IndexedDB: dashboards with their widgets, groups, deals, the server connection, hotkeys, notifications, preferences and a copy of the user's server settings. Writes are debounced and batched into one transaction, the page writes at once when hidden, and open tabs follow each other through `BroadcastChannel`. On its first start the page moves the React client's localStorage state once and keeps the old keys for one release; credentials stay out of IndexedDB. `docs/port-solid/parity.md` lists where every key went.
- Contract 1.2.0 commands, so the Solid client can make every change through the catalog: `widgets.setFrames` writes many widget frames in one database write, `widgets.update` takes a frame and the frame to restore after a collapse, `groups.update` renames, recolors and retargets a group, and `settings.list`, `settings.get`, `settings.set` and `settings.delete` read and change the user's settings. MCP 2.1 and CLI 2.1 have them as tools and subcommands.

### Changed
- `state:changed` on `/api/v2/stream` carries contract objects (`Dashboard`, `Widget`, `Group`, snake_case, µs times) instead of v1 rows; provider events carry only the provider id, not its config. Socket.IO (v1) is unchanged.
- The Module Store off-lists are known from the saved copy before the server answers (first part of parity fix 1); the add menu reads them when the shell lands.

## [3.19.0] - 2026-12-19

### Added
- SQLite storage beside Postgres (#218), for the local install. `DATABASE_URL=file:<path>` stores everything in one SQLite file; with no URL, `PROFITMAKER_MODE=local` uses `$PROFITMAKER_HOME/data/profitmaker.sqlite` (default `~/.profitmaker`). The server creates and migrates the file at start, so it no longer needs Postgres to run. The whole browser suite passes on SQLite (`bun run e2e -- --sqlite`).
- `docs/storage.md`: how the database is chosen, what differs between the dialects, and how to change the schema.

### Changed
- Routes and services read and write through repositories instead of building SQL, so they do not know which database is underneath. One implementation serves both dialects and passes the same contract tests on SQLite and on Postgres; a test fails when the two schemas drift apart. Postgres keeps its migrations, its single-statement batch writes (#95) and its registration transaction (#92).

## [3.18.0] - 2026-12-19

### Added
- One command catalog (#216) in `@profitmaker/types/contract`: 39 commands for dashboards, widgets, groups, market and account reads, providers, modules, runtime and the live page, each described once with its input and output schema, access level and target. `POST /api/v2/commands/:name` runs any of them and `GET /api/v2/commands` lists them with JSON Schemas (also in `docs/contracts/v1/commands.json`); the stream runs them too (`command` message), so a page can use one socket for data and actions. State commands go through the same checks and `state:changed` events as before, and answer contract objects with microsecond times.
- New commands: delete a group, symbols of a market, trading rules of a symbol, futures stats, account balances, orders, positions and fills, and the runtime info.

### Changed
- MCP server 2.0 (`@profitmaker/mcp`) on MCP SDK v2 (`@modelcontextprotocol/server` 2.6, spec 2026-07-28) instead of `@modelcontextprotocol/sdk` 1.x. Its tools are built from the catalog with input and output schemas, structured results and read-only and destructive hints, and each calls the server's command endpoint. Tool names follow the catalog and inputs are snake_case; `docs/mcp.md` has the table of renames, and its tool reference is generated from the catalog. Errors name the server's code, such as `NO_UI_CLIENT` when no terminal page is open.
- CLI 2.0: subcommands come from the same catalog (`profitmaker market ticker`, `profitmaker groups set-context`), flags are kebab-case of snake_case fields, and `null` clears a field.
- Contract 1.1.0: the stream's `command` and `command:result` messages, `connection_id` in `hello`, the `NO_UI_CLIENT` error code, and the dashboard, widget and group schemas.
- The hosted server reports `cloud` in `GET /api/runtime` (`PROFITMAKER_MODE` in `docker-compose.prod.yml`).

## [3.17.0] - 2026-12-19

### Added
- API v2 on the server (#214), the data path of the coming SolidJS client, described in `docs/api-v2.md`. `GET /api/runtime` (public) reports the mode (`PROFITMAKER_MODE`: local, cloud or selfhost), the release, the contract version and the features. `/api/v2/providers` lists providers with capabilities and health; `/api/v2/market/*` answers exchanges, symbols per market, trading rules, ticker, order book, trades, candles and futures stats; `/api/v2/account/*` reads balances, orders, positions and own trades of a central account. Every answer is contract v1, errors carry fixed codes, and the `X-Profitmaker-Provider` header names the provider that answered.
- Stream v2: a WebSocket at `/api/v2/stream` on the API port, on Bun's own WebSocket server and pub/sub. One upstream source per topic however many pages read it, stopped when the last one leaves. Order books go out as a snapshot and numbered deltas, so a page that misses one asks for a resync instead of drifting; a page joining a live topic gets the current book at once. Pages sign in with an `auth` message and receive `state:changed` and `ui:command` there too, so MCP commands reach v2 pages.
- Provider registry v2: providers state their capabilities (exchanges, markets, data types, push or pull, trading). Requests go to the best provider by capabilities, health and priority and fail over to the next one; three failures in a row take a provider out of rotation for 30 s, growing to 5 min. Streams fail over the same way and then retry with a growing pause.
- Remote providers: any service that answers contract v1 (another Profitmaker server, later stream and warehouse) plugs in through the JSON file named by `PROFITMAKER_REMOTE_PROVIDERS`, with a token file and its capabilities. Its answers are checked against the contract.

### Changed
- Normalization of exchange data moves from the browser to the server for API v2: ccxt, demo and module answers become contract v1 there, with microsecond times, order book levels as `[price, amount]` and price and amount steps read by the exchange's precision mode (a digit count is no longer mistaken for a step). API v1 and Socket.IO answer as before for the React client.

## [3.16.0] - 2026-12-19

### Added
- Data contract v1 in `@profitmaker/types/contract` (#212), the first step of Phase 1 of the SolidJS port. zod schemas describe market data (ticker, order book with numbered deltas, trades, candles, futures stats, symbols and trading rules), account data (balances, orders, positions, own trades), errors with fixed codes, provider capabilities and health, the `/api/runtime` answer and the messages of the coming `/api/v2/stream` WebSocket. Every time is an integer `ts_us` in microseconds with `ts_precision` saying whether the source measured whole milliseconds; a branded type keeps milliseconds out of microsecond fields at compile time.
- `docs/contracts/v1`: the JSON Schema copy of the contract, one file per schema, so services in Rust or Python can generate their types. `bun run contracts:build` rewrites it; CI fails when it differs from the schemas.

### Changed
- Bun 1.4.5 in CI and in the Docker image (was 1.3). Every package except the React client type-checks with `bun check` (TypeScript 7) instead of `tsc`, and oxlint checks them with no warnings allowed; the React client keeps tsc 5 and eslint until it is removed. Contributors need Bun 1.4.5 or later.
- ccxt follows ^4.5.98 instead of the exact pin 4.5.97; drizzle-orm 0.45.4.
- `docs/port-solid/parity.md` records the owner's decision on the React quirks: the SolidJS client fixes four of them instead of copying them. A widget switched off no longer flashes in the add menu at start, the groups menu shows account names instead of raw ids, Place Order no longer opens with an amount error, and the default dashboard opens with no console errors. The React client keeps its behavior until it is removed.

## [3.15.1] - 2026-12-19

### Added
- `docs/port-solid/parity.md` lists what the SolidJS client has to keep from the React client (#209): every widget type with its settings, default size and reference screenshot, the terminal settings, the hotkeys, and every browser storage key with what Phase 2 does with it. Credentials are marked so they stay out of IndexedDB caches. The list also records the React quirks found while building the E2E suite, for the owner to keep or fix, and the third-party modules the SDK change will affect. This closes Phase 0 of the port; baseline metrics were skipped by owner decision.

## [3.15.0] - 2026-12-19

### Added

- Browser tests for the terminal (`e2e/`, #203). Nine scenarios drive the web client in headless Camoufox on demo data: dragging with snapping, resizing from all eight handles, collapse and maximize, renaming, group colors and instruments, the settings drawers, the add-widget menu and every widget type. A run checks widget geometry and titles step by step and compares 40 screenshots with the reference in `e2e/reference/`; the SolidJS client has to pass the same scenarios before it replaces the React one. The suite runs locally (`bun run e2e`, `bun run e2e:update`, `bun run e2e -- serve`): everything stays on 127.0.0.1, the server runs in demo mode with a frozen clock, and a proxy blocks the internet. `e2e/README.md` explains the setup and how to update the reference.
- Widget frames, their parts, the menus, the instrument picker and the settings drawer carry stable `data-pm-*` attributes, which the scenarios use instead of text or CSS classes. Content that changes by itself (live feeds, the server address) carries `data-pm-volatile` and is masked in screenshots.
- The server can listen on one address: set `LISTEN_HOST`, for example to `127.0.0.1`, to keep the API and Socket.IO off the network. Unset, it listens on every interface as before. The browser tests use it, because their sign-in stub lets anyone in.

### Fixed

- Scalper and DOM Ladder trade only when their group names the account and the whole instrument (#208). Without an exchange, market or pair they show market data for Binance spot BTC/USDT, and their order buttons, hotkeys, cancel-all and flatten used to act on that default with the group's account. They now stay read-only and say what is missing: an account or an instrument. Cancel-all, close and emergency flatten on such a widget say why they did nothing instead of ignoring the click or hotkey, and Scalper shows the reason in its header, so it stays visible with the order pane hidden.
- The access-token banner no longer stays after a fresh sign-in (#204). When the terminal opened before the single sign-on session arrived, the server's first answer was 401 and "The server needs an access token" stayed on screen until a reload; the banner now hides as soon as the session exists.
- Clearing a value now reaches the server (#205). Resetting a widget's title, clearing its group, and clearing a group's account, exchange, market, pair or description used to change only the open page: the request left the field out, so the server kept the old value and brought it back on the next load or on another device. The client now sends a cleared field as `null`, and the server accepts `null` for these fields; fields that must have a value, such as a group's name and color, still refuse it. A page that talks to an older server, during a deploy or after a rollback, sends the change again without the cleared fields when that server refuses `null`, so the rest of the change is still saved. Changes to one widget or group go to the server one after another, so such a resend cannot overwrite a later change.

## [3.14.0] - 2026-12-19

### Added

- Demo mode for the server (#201). `PROFITMAKER_DEMO=1` replaces the ccxt provider with the built-in `demo` provider: an invented market (tickers, order books, trades, candles, futures statistics) and paper accounts with orders, positions, leverage and transfers. The built-in providers make no request to a real exchange and need no exchange keys; demo mode also turns off the CORS proxy and private exchange streams. Modules cannot register providers on a demo server, whatever their permissions, so the demo provider answers every request and no module receives the keys a request carries; module code can still make its own network requests. The same `PROFITMAKER_DEMO_SEED` and `PROFITMAKER_DEMO_NOW` give the same answers on every run and machine, so tests, screenshots and the public demo can rely on them. What the demo does not simulate is listed in `docs/data-providers.md`.
- The invented venue is its own package, `@profitmaker/demo-exchange`: no dependencies, integer microsecond time, tested in CI.
- `PROFITMAKER_DEMO` takes `1`/`true`/`yes`/`on` for demo mode; unset, empty or `0`/`false`/`no`/`off` runs live. Any other value stops the start, so a typo cannot leave a server running live by mistake.
- `/health` says whether demo mode is on (`demo`), and the startup log names the release. `docker-compose.prod.yml` passes `PROFITMAKER_DEMO`, `PROFITMAKER_DEMO_SEED` and `PROFITMAKER_DEMO_NOW` into the container; a value only in Compose's `.env` would not reach it.
- A paper account follows the account it stands for. A request with an `accountId` reaches the paper account of that central account, whichever of its keys the auth service hands out for reading or trading. Inline keys reach a paper account of their own, named by the API key, secret and passphrase together; the two never share one.
- Paper accounts stay bounded in memory on a long-running demo server: each keeps the 500 orders that closed last and its last 500 trades, ledger entries and transfers, holds at most 200 open orders and uses at most 200 symbols.
- The terminal tells the server which mode, demo or live, its page loaded in (`X-Profitmaker-Expect-Mode`, read from `/health`). After the server restarts in the other mode it refuses that page's orders, cancels, leverage changes and transfers with 409 until the page is reloaded, so an order the page meant as paper does not go to a real exchange, and the reverse. The check needs a page that has read the server's mode and a server of this release or later. The terminal opens only once it has read the mode of its main server; while it cannot, the connection screen checks again every 10 seconds and opens the terminal by itself once it can. The terminal sends no request to another server, and opens no market-data stream to it, before it has read that server's mode, so the prices on screen and the orders sent from them belong to one mode; while the read fails, each new request reads again. The CLI, MCP and scripts send no mode and are not checked. Earlier releases have no demo mode, so a demo server must never be rolled back past this one (`docs/docker.md`).
- A server provider sets its own pause between the writes of a `/setLeverages` batch (`leverageWriteDelayMs`). The server keeps 100 ms when a provider says nothing, which keeps exchanges under their rate limits; the in-memory demo uses none.
- Paper order, trade and transfer ids count up from the server clock at start, so a restarted demo server does not repeat an id the terminal may still show. With `PROFITMAKER_DEMO_NOW` they start from a fixed number, so a run repeats exactly, ids included.
- `docs/docker.md` says what paper trading from the terminal needs in demo mode: central accounts still go through the auth service (`AUTH_INTERNAL_SECRET`), while the REST API also takes inline keys. For a public demo it advises its own database and an auth service without real exchange keys, and notes that only a block on outbound access to exchange APIs (network or proxy layer) also stops real keys sent inline, whatever image runs.

### Fixed

- `/health` `version` now reports the release (3.14.0), the same number as this changelog and the git tag. It used to report the server package version (0.4.0).

## [3.13.3] - 2026-12-19

### Added

- `docs/port-solid/stack.md` records the stack trial for the SolidJS 2 client (#199). The trial app (Solid 2.0.5, Vite 8, router 2, Kobalte, solid-sonner, Tailwind 4, a virtual list and night-vision) passes 18 browser checks, and its first load is 81.5 kB gzip. The page also says which Bun 1.4.5 tools the repo will use (`bun check`, oxlint) and which it will not (`bun test` for the server, `Bun.password`, `Bun.sql`), and confirms zod 4 as the schema library. The trial code stays on the `spike/199-solid2-stack` branch.

## [3.13.2] - 2026-12-19

### Changed

- The window rules (snapping, bounds, drag, resize, z-order, collapse and the frame style) moved out of the React components into the new framework-free package `@profitmaker/wm-core` (#197). Widgets behave exactly as before: a seeded fuzz test compares the package with a copy of the old code on 3000 random cases per rule, and CI runs it. The SolidJS client (#196) will use the same package.

## [3.13.1] - 2026-12-16

### Fixed

- Widget settings and notification history now share one Radix `Sheet` panel. Both close on Escape, a backdrop click or the close button, keep keyboard focus inside while open and give it back to the gear or bell button afterwards.
- The notification history no longer opens under floating dashboard panels (it sat at z-index 3000) and no longer shows a bottom-sheet drag handle or scales the page behind it.
- Widget settings keep their content while the panel slides out instead of going blank.
- Removed the `vaul` dependency and the unused `components/ui/drawer.tsx`.

## [3.13.0] - 2026-12-16

### Security

- `bun audit` is clean: 45 vulnerable packages (5 critical, 25 high) are down to 0.
- The binary `bun.lockb` is replaced by the text `bun.lock`, so dependency changes are reviewable in diffs. `bunfig.toml` keeps the hoisted `node_modules` layout, and the Docker image installs from the new lockfile.
- Major updates: Vite 8 (Rolldown), Vitest 5, react-router-dom 7, Zod 4, ccxt 4.5.97, Elysia 1.4.32, MCP SDK 1.32.
- Production bundles still drop `console.log`, `console.debug` and `console.info` (#105): Vite 8 ignores `esbuild.pure`, so the calls are now marked pure for Rolldown tree-shaking.
- Removed unused `@tanstack/react-router`, `@tanstack/router-devtools` and `@tailwindcss/typography`.
- Root `overrides` lift transitive `esbuild`, `svelte` and `ws` to patched versions.

## [3.12.1] - 2026-12-16

### Removed

- The unused `exchange_accounts` table and its schema file. No code read or wrote it (keys live in the auth.marketmaker.cc vault or arrive inline per request), and its encrypted-key columns suggested an at-rest store that does not exist. Migration `0001_drop_exchange_accounts` drops it (`IF EXISTS`); the table was empty on prod. Pluggable key sources are planned in #190.

## [3.12.0] - 2026-12-16

### Added

- **Transfer widget** (#49): move funds between the wallets of one exchange account (spot, funding, USD- and coin-margined futures, margin, options, as the exchange names them). Pick the account, the source and target wallets (or swap them), the asset and the amount (Max fills the free balance); both balances are shown, and every transfer needs a confirmation. The server lists the wallets from ccxt with aliases folded into one entry each, checks the wallet names, the amount and that source and target differ before anything reaches the exchange, and requires a trade-level grant. New endpoints: `POST /api/exchange/transferAccounts`, `/transferBalances`, `/transfer`.

## [3.11.0] - 2026-12-16

### Added

- Futures Stats widget (#50). For the group's pair it shows the perpetual's mark and index price with the basis between them, the funding rate per interval with its simple yearly rate, a countdown to the next settlement (and the predicted next rate where the exchange publishes one), open interest in the quote currency and in coins, and 24h volume and change. A pair without a perpetual shows the nearest dated future with its expiry. Parts an exchange does not offer are marked as such instead of showing zeros. Refreshes every 15 s.
- Public endpoint `POST /api/exchange/futuresStats` (`{ config, symbol }`) and the optional provider method `fetchFuturesStats`. A spot pair resolves to its linear perpetual; when the funding answer has no interval, the server measures it from the funding history and caches it for 6 hours. Times in the answer are integer microseconds.

## [3.10.0] - 2026-12-16

### Added

- Chart widget indicators: SMA 20, EMA 50 and Bollinger 20, 2 over the candles; RSI 14 and MACD 12, 26, 9 in their own panes. Turn them on per chart in Widget Settings, under Indicators; the choice is saved in this browser.
- Indicators follow live candles and history loaded on scroll, and turning one on or off redraws from the candles already loaded, without a refetch. Indicator scales keep the price decimals of the instrument.

## [3.9.0] - 2026-12-16

### Added

- Trading hotkeys can be rebound. The settings of the Scalper and of the DOM Ladder list every action with its key: click it and press the new key. Bindings are shared by both widgets and saved in this browser; Reset keys restores T, Y, D, Space, Escape, R and Shift.
- A key belongs to one action: taking a key that is in use moves it and says which action lost it. Ctrl or Cmd with a digit stays reserved for the Scalper panes.
- Keys match the physical key, so they work in any keyboard layout (T is T on a Russian layout too). Button tooltips and the ladder key strip show the current keys.

### Changed

- A trading key with Ctrl, Alt or Cmd held is now a different key: Ctrl+T no longer places a market buy.

## [3.8.41] - 2026-12-16

### Added

- Data Provider Debug widget: a REST requests panel that lists every request the page makes, newest first, with time, method, status and duration, a filter and a failed count. Durations are measured in microseconds and shown in µs by default; a µs / ms switch is remembered per browser. Secret query values (tokens, keys, signatures) are masked, and only the last 300 requests are kept, in memory. (#36)

## [3.8.40] - 2026-12-16

### Added

- Balance footer: the bottom-left pill now shows the active user's real portfolio value in USD across all accounts and wallets, and today's change in USD and percent. While the terminal is open it re-reads stale balances once an hour and keeps an hourly snapshot of the total in the browser (IndexedDB, 90 days, per user, timestamps in µs); today's change is measured from yesterday's last snapshot. The change is hidden while an account is not loaded, so a missing account never reads as a loss; assets without a USD price are listed in the tooltip. (#39)

## [3.8.39] - 2026-12-16

### Added

- Order Book: a depth chart view. Two buttons in the widget title bar switch between the ladder and a cumulative depth chart: bids step up to the left of the mid, asks to the right, over a window centred on the mid. A strip on top shows the bid and ask size in that window and the mid price, and a tooltip shows depth at any price. The view is stored per widget. (#44)

## [3.8.38] - 2026-12-16

### Added

- Order Book: price grouping. A picker next to the Price column header offers steps of 1, 2, 5, 10, 25, 50, 100, 250, 500 and 1000 ticks, with the tick read from the book. Levels are summed per bucket (size and notional); bids round down and asks round up, so the grouped book never crosses and every row is a tradable price. The step is stored per widget. (#43)

## [3.8.37] - 2026-12-16

### Added

- User Balances: pick all accounts or one account in the widget settings; the widget then loads and lists only that account (the header Refresh too). A "Group by account" switch splits the table into one section per account with its USD subtotal, largest first; rows inside keep the chosen sort. (#46)

## [3.8.36] - 2026-12-16

### Fixed

- Opening the account drawer or reloading accounts no longer makes User Balances and User Trading Data fetch every account again when the account list has not changed (#40).

## [3.8.35] - 2026-12-16

### Fixed

- Saved settings of the Order Form, Trading Data and Balances widgets are validated when they load. A field added after the settings were saved now reads its default instead of `undefined`. A broken entry is dropped instead of crashing the widget, and bad values from the sync bridge are ignored. Reading settings during render no longer writes to the store (#118).

## [3.8.34] - 2026-12-16

### Removed

- The unused `context/WidgetContext.tsx` (457 lines) is deleted. It was an old copy of the widget and group state that nothing rendered or read. Widget state now has one source: `dashboardStore`, `groupStore` and the widget registry (#110).

## [3.8.33] - 2026-12-16

### Removed

- The unused alignment-guide code is removed: about 730 lines that never drew a guide. Widget snapping to edges and to other widgets works as before. It lives in `WidgetSimple` and never used this code (#111).

## [3.8.32] - 2026-12-16

### Fixed

- Production builds no longer contain `console.log`, `console.debug` or `console.info` calls; warnings and errors stay. The worst per-event debug dumps are deleted from the source too (per ticker write, per HTTP request, per chart pan, per trade print, per widget drag), so dev sessions with DevTools open stop serializing thousands of objects a second (#105).

## [3.8.31] - 2026-12-16

### Fixed

- The status-bar clock and the "Updated Ns ago" health line now tick in their own small components. Before, the 1-second clock state lived in the terminal page, so the whole dashboard (every widget wrapper, the tab bar, the menus) re-rendered every second (#106).

## [3.8.30] - 2026-12-16

### Fixed

- Order rounding refuses a market whose step has more than 12 decimals instead of snapping to a coarser grid. Large prices with float noise, such as `100000.20000000001` after one stepper click, are now snapped instead of sent raw. A value that cannot be snapped exactly makes the order form refuse the order with a clear message (#115).

## [3.8.29] - 2026-12-16

### Changed

- The ccxt instance cache no longer claims a per-user namespace it did not have. The field is now `instanceScope`, documented as an isolation key and not an access control. REST calls share one instance per exchange key, matching the exchange's per-key rate limit, and no longer carry a meaningless `u=unscoped` part. Each private-stream subscription still gets its own runtime (#97).

## [3.8.28] - 2026-12-16

### Fixed

- The SDK manifest comment and `docs/modules.md` no longer claim the client validates module manifests. The server validates them on install and on dev load; the client only checks `minTerminalApi` (#102).

## [3.8.27] - 2026-12-16

### Changed

- Every workspace package (server, client, types, sdk, cli, mcp, modules) now has a `typecheck` script, and CI runs the root `bun run typecheck` plus the CLI tests, so a type error in the types, SDK, CLI or MCP package fails the build instead of going unnoticed (#109).

## [3.8.26] - 2026-12-16

### Fixed

- The Markets diagnostic widget no longer shows the previous exchange's markets, a stale error or a finished spinner when you switch exchanges faster than the server answers: only the newest request may update the list (#117).

## [3.8.25] - 2026-12-16

### Fixed

- The large-print sound on the trades tape now plays through one shared audio context instead of creating and closing a new one per print, so a busy tape no longer runs into the browser limit on audio contexts and goes silent (#116).

## [3.8.24] - 2026-12-16

### Fixed

- Closing an order form widget now drops its form state, and a submit or market-data load that finishes after the widget closed no longer brings that state back. Before, every closed order form left an entry in memory for the rest of the session (#114).

## [3.8.23] - 2026-12-16

### Fixed

- CLI boolean flags take an optional value: `--is-default false` now turns a flag off, `--is-default` alone still means true, and a boolean the command requires (such as `dashboards delete --confirm`) is required again instead of failing later at runtime (#120).

## [3.8.22] - 2026-12-16

### Fixed

- The `modules_search` MCP and CLI command now returns the module list the server sends (`results`). It read `data` and `objects`, keys the server never sends, so agents got the raw wrapper object (#119).

## [3.8.21] - 2026-12-16

### Fixed

- REST market-data polling no longer runs forever when a widget unsubscribes while its first fetch is in flight and another widget subscribes to the same stream. Each REST run now owns a polling token; a stopped or replaced run cannot start or keep an interval, so the last unsubscribe always stops polling (#113).

## [3.8.20] - 2026-12-16

### Fixed

- The hourly expired-session cleanup no longer raises an unhandled rejection on every tick while the database is down; it logs one line and retries next hour (#98).
- Calls to auth.marketmaker.cc (exchange credentials, `/api/me/exchanges` proxy, usage pricing and ingest) and the npm module search now give up after 10 s. A peer that never answers is reported like an unreachable one (503 or 502) instead of holding the request open; a hung usage ingest can no longer stop all later flushes (#98).

## [3.8.19] - 2026-12-16

### Security

- `docker-compose.prod.yml` no longer names the server's IP address, only its public hostname. Its header now lists every variable the file reads from the server `.env` (required, needed for central-account trading, optional), where it listed only two of thirteen (#104).

## [3.8.18] - 2026-12-16

### Changed

- Order, deal, chart, dashboard and group types now have one source: `@profitmaker/types`. The client files under `src/types/` are re-export shims, so the copies can no longer drift apart (#103).
- The shared `OrderValidationRules` now carries the fields the order form really uses (`OrderBalances` with base-side balances, `balanceLoaded`, `marketPrice`, `takerFeeRate`), and `PlaceOrderResponse` carries `warnings` for a failed attached stop-loss. The client-only `ExtendedOrderValidationRules` and `OrderSubmitResponse` are gone.
- A test fails if a client type file stops being a pure re-export again. Client lint warning budget lowered from 243 to 241.

## [3.8.17] - 2026-12-16

### Changed

- CI now fails on client typecheck errors and client lint errors. Both steps used to run with `continue-on-error`. The 23 lint errors are fixed (case-block declarations, prefer-const, empty interfaces, a `require` in the Tailwind config). The 208 existing `any`s are warnings now, and the lint script caps all warnings at 243 with `--max-warnings`: a new `any` fails CI, and the cap goes down as the backlog is typed (#107).

## [3.8.16] - 2026-12-16

### Fixed

- Trades settings drawer: the Filters, Sorting and Auto-scroll sections now change the tape. They used to edit local state the widget never read, so nothing happened. The settings now live in the per-widget trades store and sync with the rest of its settings. An oldest-first tape now trims old prints, not the newest ones. The "Show last" field is gone: it repeated Trades Limit and did nothing (#78).

## [3.8.15] - 2026-12-15

### Changed

- Live candle updates are cheaper. A tick that updates the open candle or appends new ones now copies the series with its tail replaced: no map rebuild, no full sort, no immer proxy per stored candle, no console line per tick. Out-of-order or backfill updates still take the full merge. When one update both closes a candle and opens the next, the chart now also takes the final values of the closed candle.

## [3.8.14] - 2026-12-15

### Fixed

- Chart infinite scroll keeps loading history after the widget is resized. The resize recreates the NightVision instance; the range listener now re-attaches to each new instance and detaches from the one it was attached to. The old detach call never removed anything, because NightVision's `off` takes the component and the event type as two arguments.

## [3.8.13] - 2026-12-15

### Fixed

- The Orders and Positions tabs of User Trading Data keep their rows on screen while they refresh, instead of flashing an empty list. Each account's rows are replaced when that account answers; rows of a removed account, or of an account whose read failed, go away. Switching "show closed orders" or "show zero positions" still starts from an empty list, since the old rows answer a different question.

## [3.8.12] - 2026-12-15

### Fixed

- User Balances and Portfolio take one USD price per exchange and coin instead of one per balance amount. A live balance update no longer refetches tickers for every coin, the price cache no longer grows with each new amount (it holds only the coins on screen), and prices are fetched in an effect instead of during render.

## [3.8.11] - 2026-12-15

### Fixed

- Portfolio and User Balances no longer value holdings with prices up to 10 minutes old, or with any older price after a failed refresh. A ticker older than 60 s is refetched before it prices a balance, and each widget re-prices its USD values every minute while the page is visible (before, a value stayed until the amount changed). When a refresh fails, a cached price up to 10 minutes old is still shown, in amber with a "stale" note and tooltip; an older one is dropped. Portfolio now uses the same listed-market resolver as User Balances, so it no longer probes ticker endpoints for coins that have no USD market.

## [3.8.10] - 2026-12-15

### Fixed

- `PUT /api/widgets/batch` and `PUT /api/settings` no longer run two queries per item. A widget batch is one ownership query plus one `UPDATE` (each widget still gets its own position), capped at 200 widgets. A settings batch is one upsert on the `(user_id, key)` unique index, capped at 100 keys. Oversized requests are refused with a validation error before any database work, so one request can no longer queue thousands of sequential queries.

## [3.8.9] - 2026-12-15

### Fixed

- Registration creates the user, the session and the default workspace (group, server provider, dashboard, six widgets, settings) in one database transaction. A failure part way used to leave an account that could log in but had a broken or empty workspace; now nothing is kept and the request fails. Two sign-ups racing for the same email get 409 instead of a 500. The six default widgets are inserted in one statement.

## [3.8.8] - 2026-12-15

### Fixed

- The aggregated/raw trades setting works again. The client proxy dropped the fourth `params` argument of `fetchTrades`, and the server route dropped `since` and any params, so Binance always served aggregated trades. Now `params.fetchTradesMethod` (`publicGetAggTrades` or `publicGetTrades`) travels to the server, which maps it to the endpoint of the symbol's market (spot, USDⓈ-M, COIN-M) on Binance and leaves other exchanges untouched. Any other method is refused with a validation error.

## [3.8.7] - 2026-12-15

### Removed

- The market-data subscription path no longer has a `balance` branch. It stored balances under the exchange name, which no reader uses, and fetched them through the credential-less market-data connection, so it could never return private data. `subscribe(..., 'balance')` now returns an error that points to `fetchBalance(accountId, walletType)`, the account balance flow the widgets already use.

## [3.8.6] - 2026-12-15

### Fixed

- Duplicating a dashboard now saves the copy and all its widgets on the server, like creating one does. Before, the copy lived only in this browser's localStorage and was missing on other devices or after a storage reset.

## [3.8.5] - 2026-12-15

### Fixed

- Live sync no longer dies after the SSO token expires. The sync socket sends the current token on every reconnect instead of the one captured at page load; after a rejected token it reconnects by itself as soon as a new token appears (re-login or refresh); and a reconnect is marked online only after the server accepts the token.

## [3.8.4] - 2026-12-15

### Fixed

- Order Form: a buy now has to cover its notional plus the taker fee (the venue rate, 0.1% when unknown), and the buy Max size is computed after the fee and floored to the lot step. Full-balance buys no longer pass the form and then bounce at the exchange with insufficient funds.

## [3.8.3] - 2026-12-15

### Fixed

- MCP and CLI module tools (`modules_install`, `modules_enable`, `modules_disable`) can now succeed: set `PROFITMAKER_MODULES_ADMIN_TOKEN` to the server's `MODULES_ADMIN_TOKEN` and the client sends it as `X-Modules-Admin-Token` on those calls only. An admin/superuser `PROFITMAKER_TOKEN` keeps working without it. A 403/503 now says which credential is missing. Documented in docs/mcp.md and docs/cli.md; MCP tests run in CI.

## [3.8.2] - 2026-12-15

### Fixed

- A saved workspace with one broken widget no longer comes back empty. On load the invalid widget (or a dashboard without an id) is dropped, everything else is kept, the raw saved state is copied to localStorage `dashboard-store.backup`, and the console says what was dropped and why. Entries missing the deprecated widget `title` or dashboard dates are repaired instead of rejected.

## [3.8.1] - 2026-12-15

### Fixed

- Order Form: price, stop, quantity, stop-loss and take-profit fields keep what you type, so `0.5` and `0.05` can be entered digit by digit again (a leading `0` used to vanish). A comma works as the separator, arrow keys step on the exchange grid, and the +/- quantity buttons no longer add float noise.

## [3.8.0] - 2026-12-15

### Security

- Module permissions are now enforced: a backend module that calls `ctx.storage`, `ctx.jobs`, `ctx.providers.register()` or `ctx.ccxt.getInstance()` without declaring the matching permission gets a `ModulePermissionError`. Credentials passed to `ctx.ccxt` need `private-data` or `orders`. The Module Store badges now say what they guarantee, and that module code still runs inside the server.

## [3.7.0] - 2026-12-15

### Changed

- Order Form: when its group is retargeted to another symbol (from the UI or by an agent through MCP), the amount and absolute prices typed for the previous symbol are cleared and an amber notice says so. A half-filled order can no longer be sent on the wrong instrument.
- MCP: `dashboards_delete` now requires `confirm: true` and its description tells the agent to ask the user first; the CLI gets a matching `--confirm` flag.
- MCP: `groups_set_group_context`, `groups_assign_widget` and `ui_set_widget_settings` descriptions warn that they change what the user is trading on and ask the agent to check with the user first.

## [3.6.1] - 2026-12-15

### Security

- Local session tokens are now stored only as their SHA-256 digest, so a database dump or backup no longer contains usable 30-day bearer tokens. Sessions issued before this release keep working until they expire.

## [3.6.0] - 2026-12-15

### Security

- Password guessing on `/api/auth/login` is now throttled: 10 failures for one email or 30 from one client IP within 15 minutes lock further attempts for 15 minutes (`429` with `Retry-After`). Unknown emails are counted the same way, so a lock does not reveal whether an account exists.

## [3.5.2] - 2026-12-15

### Security

- Decrypted exchange keys cached for central accounts no longer stay in server memory after they expire: expired entries are dropped on access and by a sweep every minute, and the cache holds at most 500 entries (oldest evicted first).

## [3.5.1] - 2026-12-15

### Fixed

- `GET` and `PUT /api/settings/widget/:widgetId` now check that the widget is on one of the caller's dashboards. Before, any user could store settings rows against another user's widget id. Those rows were readable only by their author, but they were tied to a foreign widget. A foreign or unknown id now answers 404, and a malformed id answers 422 instead of a database error.

## [3.5.0] - 2026-12-15

### Changed

- The REST API no longer answers CORS for every origin. It now allows the same `ALLOWED_ORIGINS` list as Socket.IO (local dev origins when unset), so a foreign web page cannot read API responses in a visitor's browser. If you serve the client from a different host than the server, add that host to `ALLOWED_ORIGINS`. Scripts, the CLI and MCP send no `Origin` and are not affected.
- API responses no longer allow credentials: auth is a Bearer token, never a cookie.
- The production compose default for `ALLOWED_ORIGINS` adds the v3-demo.profitmaker.cc and profitmaker.vercel.app aliases. Before, these aliases could call the API but not open live data; now they can do both.

## [3.4.1] - 2026-12-15

### Fixed

- Widgets no longer re-render on every market-data tick of every symbol. They read the data-provider store through selector hooks (`dataProviderSelectors.ts`): actions and settings by shallow pick, and market data by slice (trades, order book, candles, ticker, balance for one instrument or account). A tick on BTC/USDT no longer re-renders an ETH/USDT order book, the order form or the settings panels.
- A subscription's `lastUpdate` is written at most once a second instead of on every message, so the subscription list stops churning while streams run.
- The order book keeps its virtualized rows between updates: its list component was declared inside the widget, so every update mounted a new list and virtualizer.
- The balances widget no longer rebuilds and re-sorts its balance list on every render.

## [3.4.0] - 2026-12-15

### Changed

- Live candles, trades and order books now arrive over the Socket.IO connection that the server already had, instead of one HTTP long-poll per update (#68). All streams of a provider, exchange and market share one socket.
- After a reconnect the client subscribes every stream again, so data keeps flowing after a network drop or a server restart. Before, the stream went quiet until the widget was reopened.
- A failed stream no longer drops to REST for good. The client retries after 1 s, 2 s and 4 s, then polls REST (shown as fallback in the widget settings) and tries the socket again every 60 s. Transient errors are retried by the server and do not interrupt the stream.
- The server names the stream in every `subscription_error`, so a refusal fails only that subscribe.

### Removed

- The `POST /api/exchange/watchTicker|watchOrderBook|watchTrades|watchOHLCV|watchBalance` routes (#94). They bypassed the provider registry and had no timeout. A `watch*` call on the client proxy without a callback now throws; use `fetch*` for a one-shot read.

## [3.3.7] - 2026-12-15

### Fixed

- Unsubscribing from a market-data stream now stops it on the exchange. Before, every symbol ever watched stayed subscribed on the shared ccxt instance for the life of the process. A channel shared by several sockets stops when its last reader leaves; exchanges whose ccxt class has no `unWatch*` (okx, kraken, bitget in ccxt 4.5.74) keep the channel until the instance closes (#70).
- Public market-data streams now hold a lease on their ccxt instance, so cache eviction and the 24h expiry no longer close an instance under live subscribers. Releasing the last stream keeps the shared instance cached, so switching instruments does not reload markets (#70).

## [3.3.6] - 2026-12-15

### Fixed

- Concurrent requests for the same exchange config now share one ccxt instance. A dashboard cold start used to build one instance and run one `loadMarkets` per request, which defeated the rate limiter, and on the websocket path opened one socket per subscription instead of one shared socket (#69).

## [3.3.5] - 2026-12-15

### Fixed

- Closing a Chart, Trades or Order Book settings drawer no longer leaves a market data stream running. The drawers subscribed under their own ids and never unsubscribed; they now act on the widget's own subscription, which the widget stops when it closes (#72).
- The Unsubscribe button in Chart settings works again: it used an id the chart never subscribed with (#72).

## [3.3.4] - 2026-12-15

### Fixed

- Market data streams now stop when the last widget leaves them. The store tracks which widget holds each subscription, so a repeated subscribe from the same widget no longer inflates the count, and an unsubscribe from a widget that never subscribed no longer drops another widget's stream (#71).
- Chart and Trades widgets cancel their pending resubscribe when settings change again or the widget closes, and the Order Book widget no longer subscribes after its cleanup ran. It also resubscribes after a provider switch instead of staying silent (#71).

## [3.3.3] - 2026-12-15

### Fixed

- The trades tape, footprint and heatmap no longer repeat the same print (#75). Every feeder (REST poll, watch call, initial snapshot) sends an overlapping window, and the store used to append it whole; on a quiet symbol one trade could show up dozens of times and volume was double-counted. Trades are now merged by trade id, kept in time order, capped at the last 1000.

## [3.3.2] - 2026-12-15

### Security

- The terminal server proxy (`/api/proxy/request`) stops reading an upstream reply past 10 MiB and answers 502 "Upstream response too large" (#74). Before, it buffered any reply whole, so one request to a huge or endless response could exhaust server memory.

## [3.3.1] - 2026-12-15

### Fixed

- Holding T or Y in the Scalper and DOM Ladder widgets no longer sends a stream of market orders (#67). Keyboard auto-repeat is ignored, and a synchronous lock lets only one order, cancel or close run at a time, so a fast double click cannot double an order either. Escape (emergency flatten) still works while an order is in flight.

## [3.3.0] - 2026-12-15

### Added

- Add the AssetFeed Mentions widget (#127, contributed by angelina-martynova): mentions per day and the sentiment index of the group's coin next to the chart, with a spike badge. It needs the user's own AssetFeed API key and says next to the key field that AssetFeed is a paid API whose free key has 100 credits a month. It refreshes once an hour and on demand, through the terminal server's proxy.
- Add the Listing module (`modules/listing`, data from ListingAPIs): a live feed of new exchange listings with alerts and filters, 7- and 30-day trends by ticker and exchange, and a stats widget. Each user streams with a key minted for their own account, so usage is counted per user.
- Let users hide modules for themselves in the Module Store. SSO admins manage modules through their role, an operator token can be entered in the store, and the Browse tab marks modules that are already installed.
- Add theme presets with a picker, the marketmaker.cc look, appearance settings, and terminal presets that bundle a palette, window chrome and a widget layout.
- Add a flat identity switcher with account management inline.
- Show the status of each account in the trading data widgets. The server reports its egress IP, so it can be whitelisted when you create exchange API keys.
- Ask for the access token again when the server rejects it.
- Add a new getting-started path, guides, a configuration reference and a known-issues page to the docs.

### Fixed

- Keep the selected identity across a page reload, and reload module visibility before modules load after an identity switch.
- Scroll the User Balances widget when its rows overflow.
- Treat a 403 (invalid token) like a 401 in the token checks, and fall back to the server token for market data and the modules API in self-hosted setups.
- Scaffold new modules into the workspace `modules/` folder by default in the CLI.
- Reject the reserved module id `host` and guard mass-unregister of modules.
- Restore the original terminal look and fix the stacking order of the user menu.

## [3.2.0] - 2026-08-20

### Added

- Add authenticated CCXT Pro private order, trade, and derivative-position streams for the scalper and DOM.
- Add a canonical private-state ledger with client/exchange order ID correlation, event deduplication, monotonic fills, and terminal-state protection.

### Changed

- Use private streams as the primary live account-state source wherever the exchange supports them, with REST snapshots for startup, reconnect recovery, safety confirmation, and fallback.
- Describe Profitmaker.cc as the open source terminal and MarketMaker.cc as the home of the quantitative research team working on several projects, including Profitmaker.

### Fixed

- Backfill account state before and after private-stream startup so fills cannot disappear in the subscription gap.
- Reauthenticate, resubscribe, and reconcile after Socket.IO or CCXT Pro reconnects while rejecting late events from older runtime generations.
- Keep leased CCXT Pro runtimes out of TTL/LRU eviction until their private subscription is released.
- Allow unauthenticated Socket.IO subscriptions for public market-data channels while continuing to require authentication for account data.
- Label cancel and reduce-only close responses as accepted requests rather than confirmed final account state.

## [3.1.4] - 2026-08-20

### Changed

- Upgrade CCXT from 4.5.45 to 4.5.74.
- Preserve the legacy `coinbaseadvanced`, `gateio`, and `huobi` exchange IDs after their removal from CCXT.
- Clarify that MarketMaker.cc is a separate product and that its automated quoting engine is not included in this repository.

### Fixed

- Reconcile open orders and the live position before emergency flattening so a fill racing with cancellation cannot leave exposure sized from stale state.
- Assign client order IDs to every entry, close, stop-loss, and take-profit order path.
- Report the installed CCXT package version in health checks despite the incorrect ESM runtime constant in CCXT 4.5.74.

## [3.1.3] - 2026-08-17

### Fixed

- Pass the postpaid usage metering feature flag into the production server container.

## [3.1.2] - 2026-08-17

### Fixed

- Align usage ingestion and signed pricing snapshots with the registered `profitmaker` service identifier.

## [3.1.1] - 2026-08-17

### Security

- Verify the auth-service HMAC before accepting a cached pricing snapshot.

## [3.1.0] - 2026-08-17

### Added

- Non-blocking postpaid usage checkpoints for authenticated Socket.IO market-data subscriptions.
- Cached default-free operation pricing and billing metadata in subscription acknowledgements.

### Changed

- Streaming usage is measured by active logical subscription time; reconnect, heartbeat and provider outage time remain free.
