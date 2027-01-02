# Widgets

A widget is a window on a dashboard: a chart, an order book, an order form, a table of balances. This page lists the
widgets of the terminal, says what each of them does with your data, and shows how to add one.

To add a widget to a dashboard, right-click the empty area and pick one from the menu.

## Widget types

The built-in types are listed in `packages/web/src/widgets/catalog.ts`. The category decides the section of the add menu.

| Type | Title | Category | Shows |
|------|-------|----------|-------|
| `chart` | Chart | public | Live candles with volume, indicators, news and signal marks |
| `orderbook` | Order Book | public | Live book with depth and spread |
| `trades` | Trades | public | Live tape |
| `footprint` | Footprint | public | Clusters: bid and ask volume per price, imbalances, point of control |
| `heatmap` | Heatmap | public | Order book depth over time with trades on top |
| `futuresStats` | Futures Stats | public | Funding, open interest, mark and index price of the pair's perpetual |
| `news` | News | public | Headlines about the pair's coin and the wider market |
| `signals` | Signals | public | Daily rules on US stocks and indexes (only when the server has a signal source) |
| `assetfeedMentions` | AssetFeed Mentions | public | How often the coin is talked about and how bullish the talk is |
| `userBalances` | User Balances | private | Balances of your accounts, as a table or a pie |
| `userTradingData` | User Trading Data | private | Your trades, positions and open orders |
| `orderForm` | Place Order | private | Buy and sell orders |
| `dom` | DOM Ladder | private | Price ladder with click-to-trade and hotkeys |
| `scalper` | Scalper | private | Clusters, bubbles, the book and the tape on one price axis |
| `leverages` | Leverages | private | Leverage per pair, set one by one or in bulk |
| `transfer` | Transfer | private | Moves funds between the wallets of one exchange account |
| `deals` | Deals | private | Deals built from your fills |
| `portfolio` | Balance | system | Allocation across accounts |
| `transactionHistory` | Transaction History | system | Deposits, withdrawals, transfers and fees by day |
| `dataProviderSettings`, `dataProviderSetup`, `dataProviderDebug` | Data Provider … | diagnostics | How the page gets its data, and the raw state of its subscriptions |
| `exchanges`, `markets`, `pairs` | … Diagnostic | diagnostics | What the server knows about exchanges, markets and pairs |
| `system.moduleStore` | Module Store | system | Installs and switches modules and built-in widgets |
| `system.docs` | API & Agents | system | How to drive the terminal over HTTP, the CLI and MCP |

Two more names appear only in saved layouts: `custom` (an old name of Balance) and `orderBook` (an old spelling of
`orderbook`). A module adds types of the form `<moduleId>.<widgetName>`; see [Modules](modules.md).

The server and the MCP tools take the list from `packages/types/src/widgetTypes.ts`. A test
(`packages/web/src/widgets/catalog.test.ts`) keeps it equal to the catalog of the client.

## Trading widgets

Market data arrives over the stream of the server (`/api/v2/stream`), with REST polling while the stream is down.
Account data goes through the commands of the server, which holds the keys; a widget names only the account. Where the
server streams own orders ([Stream](api-v2.md#stream)), the ladders hear of a change at once; elsewhere they ask for the list. Orders,
transfers and leverage need an account with the right to trade.

- **Chart, Order Book, Trades.** Public data of the group's instrument. The chart draws with NightVision or TradingView
  Lightweight Charts (Settings, Engine).

- **Place Order.** Market and limit orders for the account and instrument of the group. A market order can carry a take
  profit and a stop loss, which the server keeps as [conditional orders](conditional-orders.md); their distance can
  change with time after the entry ([distance by time](conditional-orders.md#distance-by-time)). Amounts and prices are put on the exchange's lot and tick grid before sending: the amount down, a buy price
  down, a sell price up. Settings hold the defaults of a new order (post only, reduce only) and a confirmation step. A
  click on a price in the Order Book of the same group fills the price field. Under the amount field, a control sizes
  the amount as a percentage of the free balance — taken of the quote or the base currency, and of this account or of
  all connected accounts — on spot markets; picking it only fills the amount field, and an unknown balance or price
  disables it with a short reason. On exchanges where each order carries its
  own leverage (KuCoin futures, Bitfinex perpetuals, HTX coin-margined contracts) the form has a Leverage field. It is
  remembered in this browser for the account and the pair, and the DOM Ladder and the Scalper use the same one. Left
  empty, the exchange takes its default: 1x on KuCoin and HTX, 10x on Bitfinex.

- **DOM Ladder.** A fixed price grid with the book, your orders and recent prints per row. A click on a bid cell places
  a limit buy at that row, on an ask cell a limit sell; a click on your own size cancels those orders. Conditional orders
  that the server keeps (take profit, stop loss, trailing stop, stop) show as a tag on the row where they fire. The
  leverage next to the quantity shows where each order carries its own. Clicks at different prices do not wait for one
  another; a second click on the same side at the same price does nothing until the exchange has answered the first, and the
  status line says so. Cancel all, close and flatten do not wait either, and the status line says when an order was still on the way,
  because they may have missed it.

- **Trades.** The live tape, newest first. It follows new prints while you stand at the newest one. Scroll away and the
  rows you read stay in place while prints are added. It follows again once you scroll back to the newest print or press
  Newest, a button that shows until then. The setting Auto-scroll turns the following off. After a lost connection the
  tape reads the trades it missed. When the exchange gives no history that far back, a dashed line marks the place and
  says for how long there is no data. The tape of the Scalper does the same.

- **Scalper.** Several views of one instrument on one shared price axis, so a price sits at the same height in all of
  them. Clusters, bubbles and the book are on by default; tick candles and the tape are off. The keys 1 to 5 toggle the
  panes, a pane moves when you drag its header and resizes by the divider next to it. The wheel pans, Shift and the wheel
  set the row height, Ctrl and the wheel set the price step. Trading works as in the DOM Ladder.

- **Hotkeys** of the DOM Ladder and the Scalper, while the widget has focus: T buys at market, Y sells at market, D
  flattens the position, Space cancels all orders, Escape does both, R changes the follow mode, Shift snaps to the
  price. They are kept in this browser and can be changed in the settings of either widget.

- **User Balances.** Every balance of your accounts, one row per coin, wallet and account, with free, locked and total
  amounts and the value in USD.

- **User Trading Data.** Trades, positions and open orders of one account or all of them.

- **Leverages.** Every derivatives pair of an account with the range the exchange publishes. The leverage that is set now
  is read for the pairs on screen, in chunks of 50, because some exchanges answer only pair by pair. Set one pair, or all
  shown pairs to a number or to the maximum of each. A bulk run is confirmed first, goes in chunks of 20 with progress and
  a Stop button, and reports the pairs the exchange refused.

- **Transfer.** Moves funds between the wallets of one exchange account, for example spot, funding and futures. The server
  names the wallets; an exchange without transfers says so. Every transfer is confirmed first, and the widget then shows
  the transfer id and reads both balances again.

- **Deals.** A deal is a set of fills with its value bought and sold, fees and P&L, all computed from the fills. Import
  makes a deal of each round trip of a symbol: the position leaves zero and comes back. Deals are kept in this browser.

- **Balance.** The allocation of all accounts by asset, as a donut and a table whose rows open into the accounts and
  wallets. Balances carry no purchase price, so the widget shows no P&L.

- **Transaction History.** Balance movements of every account, newest first, grouped by day, with a search. Read when the
  widget opens and on refresh, never polled.

## The window

Every widget sits in the same window, `packages/web/src/windows/WidgetFrame.tsx`:

- drag by the header, resize by any edge or corner; frames snap to each other and to the edges of the work area;
- collapse, maximize and close with the buttons in the header;
- rename with a double click on the title;
- choose the group with the colored button, and the instrument with the search button next to it;
- open the settings with the gear, on widgets that have them.

The rules (snap distance, smallest size, bounds, slots of collapsed windows, order of windows) are in
`packages/wm-core`; see its README. During a drag only the `transform` of the window changes. The new frame is saved
once, when the pointer goes up.

A widget that throws shows its error inside its own window with a retry button. The others keep working.

## On a phone

Below 768px wide the terminal has no windows. One widget of the dashboard
fills the screen, and the bar at the bottom switches between widgets and adds
new ones. Dragging, resizing, collapsing and maximizing are off. The saved
positions are not touched, so the same dashboard looks as before on a wide
screen. The version is at the bottom of the add sheet.

## Groups

A group shares an account, an exchange, a market and a pair between widgets. Pick BTC/USDT on Binance in one widget and
every widget of the group follows. The colored button in the header shows the group. A widget without a
group of its own follows the selected group, or the transparent one, which is the default.

## Adding a built-in widget

A widget for your own use or for the community is better as a [module](modules.md): it needs no change in the core. The
steps below are for widgets that ship with the terminal.

1. **Write the body** in `packages/web/src/widgets/<name>/`. It is a SolidJS 2 component that gets a `WidgetEnv`
   (`packages/web/src/widgets/env.ts`):

   ```tsx
   import { Show, createMemo } from 'solid-js';
   import type { WidgetEnv } from '../env';
   import { formatPrice } from '../format';
   import { useMarketHandle } from '../market';

   /** The last traded price of the group's pair. */
   export default function LastPrice(props: WidgetEnv) {
     const trades = useMarketHandle(props.data, () => props.instrument(), 'trades');
     const last = createMemo(() => trades()?.trades().at(-1));
     return (
       <div class="h-full overflow-auto p-4">
         <Show when={last()} fallback={<p class="text-terminal-muted">Waiting for the first trade…</p>}>
           {(t) => <p class="text-lg tabular-nums">{formatPrice(t().price)}</p>}
         </Show>
       </div>
     );
   }
   ```

2. **List it** in `packages/web/src/widgets/catalog.ts`: type, title, description, icon (a named import from `lucide`),
   category and default size. Set `needsTransparentGroup` for a widget that shows an instrument, and `hasSettings` if it
   has a settings panel.
3. **Connect the code** in `packages/web/src/widgets/registry.ts` with `lazy(() => import(…))`, so the widget is a build
   chunk of its own and loads on first use.
4. **Tell the server** by adding the type to `packages/types/src/widgetTypes.ts`. Agents can then add the widget too.
   `catalog.test.ts` fails until the lists agree.
5. **Test it** with the helpers of `packages/web/src/widgets/testing.ts`, and add it to an E2E scenario if it draws
   something new ([e2e/README.md](../e2e/README.md)).

What a body gets from `WidgetEnv`:

| Field | What it is |
|-------|------------|
| `widget()`, `setConfig(patch)` | The saved widget, and a change to its own settings (`config`), which the server stores |
| `group()`, `instrument()` | The group it follows and the instrument, `null` until the group names exchange, market and pair |
| `data` | Market data. Use it through `useMarketHandle` |
| `bus` | Commands and queries of the server, and changes to the workspace |
| `portfolio`, `deals` | Your accounts with their balances, and your deals |
| `prefs`, `hotkeys`, `look()` | The time zone and other preferences, trading hotkeys, and the look that the theme gives books and tapes |
| `notify(…)` | A toast that also stays in the list of notifications |
| `picks` | Prices picked in one widget for the others of its group |
| `system` | The connection, the runtime of the server and its modules |

Rules that keep widgets fast and predictable:

- **Settings are data from outside.** Read `config` field by field with a default for each, as the `config.ts` files next
  to the widgets do. An old layout or an agent can put anything there.
- **One subscription per key.** `useMarketHandle` shares a subscription between widgets on the same instrument and
  releases it when the instrument changes or the widget closes. Do not open sockets of your own.
- **Long lists are virtual.** The tape and the diagnostics lists keep only the visible rows in the page.
- **Charts and grids draw on a canvas.** Read the data in an effect and draw once per frame.
- **No account, no trade.** A widget that trades uses the account and instrument of its own group and says what is missing.
  It never falls back to another account.

## AssetFeed Mentions widget

`assetfeedMentions` shows, for the coin of the selected group, how many posts mention it per day (bars) and the
[AssetFeed](https://assetfeed.com) sentiment index (line, 0 very bearish to 100 very bullish), plus a badge when
the newest day holds at least twice the usual mentions. The badge needs a usual of at least five mentions per day, so a
rise from one to three mentions shows no badge. The widget starts with 7 days, the window every AssetFeed key covers. The data
may be behind, so the newest day can be the day before yesterday; the count is shown with its date, and a day without a
count is not read as zero. The buttons ask for up to 90 days; more than 7 needs a key that includes it. A refused
request shows what happened and what to do.

- **Key.** The widget asks for an AssetFeed API key on first use. AssetFeed is a paid API: a free account gets
  100 credits a month, and the widget says so next to the key field. The terminal server keeps the key for the signed-in
  user, in the keychain, its database or its memory ([user secrets](configuration.md#user-secrets)), and never sends it
  back. The widget only knows whether a key is set, and offers Replace key and Remove key. A key that an earlier version
  left in the browser's `localStorage` moves to the server once and is deleted there.
- **Calls.** The widget runs the `assetfeed.mentions` command. The server calls
  `GET https://api.assetfeed.com/api/v2/get_chart_data` (`kind=mentions` and `kind=index`) with the user's key. Each
  refresh is two requests. The server keeps an answer for six hours (one hour if the sentiment request failed) and shares
  it between widgets of the same user, coin and period; the refresh button asks again, at most once a minute. The widget
  asks the server once an hour, which mostly answers from that cache, so an open widget does not use up a key's credits
  on data that changes once a day.
- **Sentiment.** If the index request fails (usage limit, network), the widget shows "Sentiment unavailable" rather
  than "Not enough posts", which is kept for days with too few posts.
- **Coins only.** The pair `BTC/USDT` (or `BTC/USDT:USDT`) is read as the coin `BTC`.

## Futures Stats widget

`futuresStats` shows what the derivatives market of the group's pair looks like right now. A spot pair such as
`BTC/USDT` shows its perpetual (`BTC/USDT:USDT`); a contract symbol is shown as is.

- **Price.** Mark price (what the exchange uses for P&L and liquidations), index price (the spot price it tracks)
  and the basis between them in percent.
- **Funding.** The rate of the coming settlement in percent per interval, the interval, the simple yearly rate
  (rate × settlements a day × 365, shown only when the interval is known), a countdown to the settlement and the
  predicted next rate when the exchange publishes one. Positive funding means longs pay shorts.
- **Open interest.** Value in the quote currency, and the amount in coins (linear contracts) or contracts (inverse).
  When the exchange gives only the amount, the value is amount × contract size × mark price (linear) or
  amount × contract size (inverse).
- **Activity.** 24h volume in the quote currency and 24h change.
- **Dated futures.** When the pair has no perpetual, the nearest live dated future is shown with its expiry instead of
  funding.
- **Gaps.** A part the exchange does not offer through ccxt says "Not offered by <exchange>"; a part that failed this
  time says "Failed to load, retrying". A pair with no derivatives market shows the server's reason.
- **Calls.** The `market.futuresStats` command (public, no keys) every 15 seconds. The server reads ticker, funding rate and open interest in parallel with ccxt. When the funding answer has no interval, the
  server asks `fetchFundingInterval` or measures the gap between the two latest settlements in the funding history,
  and keeps the result for 6 hours. Times in the answer are integer microseconds (`nextFundingUs`, `expiryUs`,
  `asOfUs`).

## News widget and news marks

`news` lists headlines, newest first, with the time, the site and the coins each one names. A click opens the article
in a new tab.

- **Feeds.** The first tab follows the coin of the group's pair (`BTC/USDT` and `BTC/USDT:USDT` are both `BTC`,
  `1000PEPE/USDT` is `PEPE`). The others are kinds of source: Crypto, Business, Regulators and Central banks. The
  choice is kept in the widget config (`feed`: `coin`, `media`, `wire`, `regulator` or `macro`). A group without
  a pair opens on Crypto.
- **Coins.** The news source tells which coins a headline names. It knows large coins by name; a small one can have
  no headlines, and the widget then offers the Crypto feed.
- **Times.** The list goes by publication time, in the terminal's time zone. The tooltip of a time says when the
  headline was published and how much later it reached the feed, usually a few minutes.
- **Calls.** The `news.search` command, once a minute; scrolling down reads older pages of 50, up to 1000 headlines.
- **On the chart.** Settings, Marks, News puts a mark under the candle in which a headline about the pair's coin was
  published. Marks closer than their width join into one with a count. Point at a mark, or move to it with Tab and the
  arrow keys, to see its headlines; Escape closes the card. The marks work on both chart engines and are off by default
  (`news: true` in the widget config).
- **Server.** The server reads the headlines from a news-warehouse service named by `NEWS_WAREHOUSE_URL` (see
  [configuration.md](configuration.md#news)) and keeps an answer for 30 seconds. The address and the token never reach
  the page. Without the setting the widget says that news is not connected. Demo mode serves invented headlines.

## Signals widget and signal marks

`signals` shows where daily trading rules on US stocks and indexes stand. The rules read closed trading days, so the
list changes once a day, after the US close.

- **States.** Confirmed, Waiting for confirmation, Getting close and Cancelled, in this order, the latest change first.
  Rules with nothing to say now are folded under a line at the end of the list. Each rule has the day its present state
  began on, and History lists the days it was confirmed or cancelled on in the last 180 days.
- **Which rules.** A group with a pair that follows a US ticker shows the rules of that ticker, and a tab All shows the
  rest (`all: true` in the widget config). A derivative goes by its name (`SPY/USDT:USDT` is `SPY`), a tokenized stock
  by the names exchanges give it (`SPYB/USDT`, `AAPLX/USDT`). `SPX` on a crypto exchange is a memecoin, so the index is
  matched only as `US500` or `SPX500`. With any other pair the widget shows the whole list.
- **How far to trust them.** Each rule says what a test on real market history found: Beat chance in a test, No better
  than chance in a test, Too few trades to judge, or Not tested on history (`test.verdict` in the answer). Chance is the
  same signals moved to other dates. History gives the numbers: the trades, the mean result of a trade after costs and
  the same by chance. A rule without a verdict is one the service says nothing about. The line at the bottom names the
  last closed day and sums up the rules shown.
- **On the chart.** Settings, Marks, Signals marks the days a rule on the pair's ticker was confirmed or cancelled, at the
  candle of that day's US close, for the last 400 days. The marks work on both chart engines, open a card like the news
  marks do, with the verdict of the test in it, and are off by default (`signals: true` in the widget config).
- **Calls.** The `signals.list` command every 5 minutes. A signal places no order: an agent that acts on one proposes an
  order with `orders_propose`, and the owner confirms it.
- **Server and access.** The server asks the control panel named by `CONTROL_PANEL_URL` (see
  [configuration.md](configuration.md#signals)) with the sign-in token of the user who asks, and the control panel
  decides who may see signals. Without the setting neither the add menu nor the Module Store offers the widget. Demo mode
  serves invented rules.