# Widgets

## Overview

Widgets are the building blocks of the trading terminal. Each dashboard contains a collection of widgets that can be freely positioned, resized, minimized, and grouped.

## Widget Types

Widgets are resolved at runtime through the **WidgetRegistry**
(`src/modules/registry.ts`), keyed by a `type` string. Built-ins are registered
in `src/modules/builtinWidgets.tsx`; modules register theirs at load time. The
`type` is a free-form string (`WidgetSchema.type` = `z.string().min(1)`); the
former enum is kept as `BUILTIN_WIDGET_TYPES` for reference.

Every data widget renders **live exchange data**, never mock or placeholder
fixtures. Public market data (chart, order book, trades) streams through the
data-provider layer; private widgets (balances, trading data, deals, transaction
history, portfolio, order form) resolve per account via the central-accounts
`{ accountId }` flow (`want: 'read'` for reads, `'trade'` for orders) — the
server attaches the vault keys before calling CCXT, so the browser never holds
secrets. Each private widget gates on `acc => !!acc.id` (any listed account, own
or shared-with-read) rather than client-side key presence.

`category` controls where a widget appears: `public` → Public Data menu,
`private` → Private Data menu, `diagnostics` → Diagnostics submenu, `module`
widgets → Modules. `system` widgets are registered (renderable from saved
dashboards) but not offered in the add-widget menu.

Built-in types:

| Type | Component | Category | Description |
|------|-----------|----------|-------------|
| `chart` | `Chart.tsx` | public | Live OHLCV candlestick chart (Night Vision or TradingView Lightweight Charts), with news and signal marks on request |
| `news` | `widgets/news/News.tsx` (SolidJS client) | public | Headlines about the coin of the selected group, or about the market, each with a link to its source |
| `signals` | `widgets/signals/Signals.tsx` (SolidJS client) | public | Where daily trading rules on US stocks and indexes stand after the last US close. Offered only where the server has signals |
| `orderbook` | `OrderBookWidget.tsx` | public | Live order book (bid/ask depth, spread) |
| `trades` | `TradesWidget.tsx` | public | Live trade feed (filtering, aggregated mode) |
| `footprint` | `FootprintWidget.tsx` | public | Cluster chart: bid/ask volume per price, imbalances, POC. In the SolidJS terminal the server keeps the bars, so a reload shows them at once |
| `heatmap` | `HeatmapWidget.tsx` | public | Order-book depth over time, with trades on top |
| `assetfeedMentions` | `AssetFeedMentionsWidget.tsx` | public | How often the selected coin is talked about and how bullish the talk is ([AssetFeed](https://assetfeed.com/api) API key) |
| `futuresStats` | `FuturesStatsWidget.tsx` | public | Funding rate and countdown, open interest, mark/index price and basis of the pair's perpetual |
| `userBalances` | `UserBalancesWidget.tsx` | private | Real balances across all accounts, table or pie view (Recharts), USD-valued |
| `dom` | `DomLadderWidget.tsx` | private | Price ladder with click-to-trade and scalper hotkeys |
| `scalper` | `ScalperWidget.tsx` | private | Cluster + bubbles + DOM on one shared price axis, with click-trading |
| `userTradingData` | `UserTradingDataWidget.tsx` | private | Tabs: trades, positions, open orders (real, per account) |
| `leverages` | `LeveragesWidget.tsx` | private | Leverage per pair on one account (swap/futures), with single and bulk set |
| `transfer` | `TransferWidget.tsx` | private | Move funds between the wallets of one exchange account (spot, funding, futures, margin) |
| `deals` | `DealsWidget.tsx` | private | Deal tracking aggregated from real trade history |
| `orderForm` | `OrderForm.tsx` | private | Place buy/sell orders — live ticker + real balance |
| `dataProviderSettings` | `DataProviderSettingsWidget.tsx` | diagnostics | Configure data providers |
| `dataProviderSetup` | `DataProviderSetupWidget.tsx` | diagnostics | Initial provider setup wizard |
| `portfolio` | `Portfolio.tsx` | system | Cross-account allocation overview (USD-valued) |
| `transactionHistory` | `TransactionHistory.tsx` | system | Real exchange ledger, grouped by date |
| `custom` | `Portfolio.tsx` | system | Legacy alias, rendered as Portfolio |
| `system.moduleStore` | `ModuleStoreWidget` | system | Browse / install / enable modules |
| `system.docs` | `DocsWidget` | system | In-app API / CLI / MCP reference |

Dev-only diagnostic widgets (registered only when `import.meta.env.DEV`) expose
raw provider/exchange internals: `exchanges`, `markets`, `pairs`, and
`dataProviderDebug`.

## Trading Widgets in Detail

All of the widgets below render **live exchange data**. Reads route through the
data-provider store; private reads (balances, trades, orders, positions, ledger)
go via the central-accounts `{ accountId }` flow.

- **Chart / Order Book / Trades** (`Chart.tsx`, `OrderBookWidget.tsx`,
  `TradesWidget.tsx`) — public market data. Each carries a group selector and
  uses a transparent group, so picking exchange / market / pair flows to linked
  widgets. Streams over WebSocket (CCXT Pro) with REST fallback.

- **User Balances** (`UserBalancesWidget.tsx`) — real balances across every
  account, both `trading` and `funding` wallets, fetched with
  `initializeBalanceData(accountId, walletType)`. Filter / sort, hide-small-amounts,
  USD valuation (stablecoins 1:1, otherwise `CURRENCY/USDT` ticker bid), a total
  portfolio line, and a table-or-pie view (`UserBalancesPieChart`, Recharts).
  Header refresh button clears then re-fetches.

- **User Trading Data** (`UserTradingDataWidget.tsx`) — three tabs backed by real
  per-account calls: **Trades** (`UserTradesTab` → `fetchMyTrades`), **Positions**
  (`UserPositionsTab` → `fetchPositions`), **Orders** (`UserOrdersTab` →
  `fetchOpenOrders`). An account selector (all / one) drives every tab; the header
  refresh button re-fetches the active tab via an imperative handle. Long lists are
  virtualized.

- **Leverages** (`LeveragesWidget.tsx`) — leverage settings for one account's
  derivative pairs. Two sources kept apart: `leverageMarkets(accountId, marketType)`
  gives every pair plus the cap the exchange publishes (from market metadata, so
  it is immediate and complete), while `fetchLeverages(accountId, symbols?)` gives
  what the account actually has set. Only some exchanges answer for everything at
  once: bybit has no batch call, and the no-symbol fallback (open positions) says
  nothing about the pairs an account is flat on. So the table is virtualized and
  reads leverage for the rows on screen as you scroll or filter (debounced, one
  request per visible batch, each symbol asked at most once per reload); "Load
  all" walks whatever is left in chunks of 50 with progress. Per-symbol reads run
  5-at-a-time server side, which is what keeps a 50-pair chunk from being 50
  round-trips end to end, and results are cached there for 5 minutes per account
  (invalidated per pair on write), so reopening the widget does not re-read the
  whole exchange. The reload button passes `refresh` and bypasses that cache.
  Writing goes through `setLeverages(accountId, symbols,
  target)` in chunks of 20: per-row set, "set all shown to X", and "set all to
  max" (each pair's own published maximum). Bulk runs are confirmed in a dialog
  first and report per-symbol failures — an open position makes the exchange
  refuse the change. A donut summarizes how many pairs sit in each leverage
  bucket (1x, 2-5x, 6-10x, 11-20x, 21-50x, 50x+).

- **Transfer** (`TransferWidget.tsx`, helpers in `transfer.ts`) — moves funds
  between the wallets of one exchange account. The wallet list comes from the
  server (`POST /api/exchange/transferAccounts`, public): ccxt's
  `accountsByType` with aliases folded into one entry per wallet (binance:
  Spot, Funding, USD-margined futures, Coin-margined futures, Cross margin,
  Options; okx: Trading, Funding; bybit: Unified trading, Funding, ...). An
  exchange without `has.transfer` or with fewer than two wallets shows
  "Transfers not available". Balances of both sides come from
  `/transferBalances` (`want: 'read'`); the asset list shows what the source
  wallet holds, stablecoins first; Max fills the free balance and an amount
  above it disables the button. Every transfer is confirmed in a dialog, then
  sent to `/transfer` (`want: 'trade'`). The server checks the request before
  ccxt sees it: known wallet names, different source and target, amount above
  zero; the currency is upper-cased. On success the widget shows the
  exchange's transfer id and status and reloads both balances.

- **Scalper** (`ScalperWidget.tsx`, helpers under `widgets/scalper/`) — the
  scalper.marketmaker panel, ported from `scalper-iced` (Unlicense). Several
  views of one instrument share a single price axis (`scalper/priceAxis.ts`), so
  a price sits at the same height in all of them: cluster chart, bubbles and the
  DOM ladder are on by default, the tick chart and tape are a click or Ctrl+2/5
  away. Panes are reorderable by dragging their header chip and resizable by the
  dividers between them (`scalper/panelLayout.ts`).

  The Rust app read `{orderbook, clusters, ticks}` from a Go aggregator; here the
  same three shapes are built in the browser from the terminal's own order-book
  and trade streams (`scalper/scalperFeed.ts`) — tick candles group a fixed
  number of prints rather than a fixed duration, and clusters are restated from
  the footprint aggregator so the aggressor rule has one implementation.

  On the axis: wheel pans, Shift+wheel zooms, Ctrl+wheel walks the grouping
  ladder, `r` toggles follow (auto/locked/manual), Shift re-centres. Trading
  mirrors the DOM ladder — clicking a ladder row places a limit order there,
  `t`/`y` buy/sell at market, `d` flattens, Space cancels everything, Escape does
  both. All of it needs an account on the widget's group; without one the panes
  still render, the buttons do not.

  The bottom bar (`scalper/panes/BottomPanes.tsx`) ports the Rust panel's three
  sections — position, order entry, session P&L. In `scalper-iced` all three read
  from stubs because it had no private feed; here they are backed by the account
  being polled, and P&L is computed from its own fills since local midnight
  (`scalper/scalperPnl.ts`: average-cost, sign-aware, flips realize only the
  closing part, symbols kept apart).

  Every pane, every bottom section, the header strip and both aggregation knobs
  are switchable from the widget's settings drawer, which writes to the same
  per-widget store (`store/scalperWidgetStore.ts`) the widget reads — so the
  header chips and the settings switches are two views of one state.

- **Deals** (`DealsWidget.tsx`) — deal tracking built from real trade history.
  "Sync from account" pulls `fetchMyTrades` for each account and aggregates trades
  into deals (grouped by symbol) in the persisted `dealsStore`; the per-deal "Add
  Trades" picker (`MyTradesWidget`, also `fetchMyTrades`-backed) is the other live
  entry point. P&L is computed in deal details, not faked at the source.

- **Order Form** (`OrderForm.tsx`) — places real orders. Reads the instrument from
  the selected group (account / exchange / market / pair), subscribes to the live
  **ticker** for the last price, and loads the real account **balance** to drive
  available / holdings / max-amount and cost estimation. Market / limit / stop
  order types, optional stop-loss & take-profit, persisted defaults (order type,
  TIF, post/reduce-only), and an optional confirm-before-submit gate. Submit calls
  `placeOrder` (trade write via the `accountId` flow).

- **Transaction History** (`TransactionHistory.tsx`) — real account ledger via
  `fetchLedger(accountId)` (deposits / withdrawals / transfers / trades / fees),
  merged across accounts, grouped by date (Today / Yesterday / full date), with
  in/out direction coloring and a client-side search. Empty when the account has
  no ledger movements.

- **Portfolio** (`Portfolio.tsx`) — cross-account allocation. Loads every
  account's balances, values them in USD (stablecoin 1:1, else `CURRENCY/USDT`
  ticker bid), and shows total value, Assets / Accounts KPIs, an allocation
  **donut** (one slice per asset, color-matched to the per-asset table below it),
  and a per-asset breakdown with allocation bars. No cost basis is available from
  balances, so P&L columns are intentionally omitted rather than faked.

## Widget Container: WidgetSimple

Every widget is wrapped in `WidgetSimple` (`src/components/WidgetSimple.tsx`), which provides:

- **Drag** -- click and drag the title bar
- **Resize** -- 8 resize handles (edges + corners)
- **Minimize** -- collapses to a small bar at the bottom
- **Maximize** -- fills the viewport, restores on second click
- **Title editing** -- double-click the title to rename
- **Close** -- removes the widget from the dashboard
- **Settings** -- gear icon, opens widget-specific settings panel
- **Group selector** -- colored circle showing the widget's group
- **Z-index** -- click brings widget to front

The exact rules (8 px snapping, 250 x 150 minimum size, bounds, collapse slots,
z-order) live in `packages/wm-core`; see its README.

### Props

```typescript
interface WidgetSimpleProps {
  id: string;
  title: string;
  defaultTitle: string;
  userTitle?: string;
  children: ReactNode;          // The actual widget content
  position: { x: number; y: number };
  size: { width: number; height: number };
  zIndex: number;
  isActive: boolean;
  groupId?: string;
  widgetType: string;
  showGroupSelector?: boolean;
  headerActions?: ReactNode;    // Extra buttons in the title bar
  onRemove: () => void;
}
```

## Widget Grouping

Widgets can be assigned to groups via the `groupStore`. A group shares context (exchange, market, trading pair, account) across all its widgets. This means selecting "BTC/USDT on Binance" in one group member automatically updates all others.

Groups are identified by a color indicator on each widget's title bar.

## How to Create a New Widget

> For community or full-stack widgets, build a **module** instead of editing the
> core — see [Modules](modules.md). The steps below are for built-in widgets that
> ship with the terminal.

### 1. Create the component

Create `src/components/widgets/MyNewWidget.tsx`:

```tsx
import React from 'react';

const MyNewWidget: React.FC = () => {
  return (
    <div className="p-4 h-full overflow-auto">
      <h3 className="text-sm font-medium text-terminal-text">My Widget</h3>
      {/* Widget content */}
    </div>
  );
};

export default MyNewWidget;
```

### 2. Register it in the WidgetRegistry

In `src/modules/builtinWidgets.tsx`, import your component and add a
`WidgetDefinition` to `BUILTIN_DEFINITIONS`:

```tsx
import MyNewWidget from '@/components/widgets/MyNewWidget';

// inside BUILTIN_DEFINITIONS:
{
  type: 'myNewWidget',
  title: 'My Widget',
  icon: 'PieChart',                 // a lucide name in resolveIcon's map
  category: 'public',               // 'public' | 'private' | 'diagnostics' | 'system'
  defaultSize: { width: 500, height: 400 },
  Component: adaptComponent(MyNewWidget), // adapter maps WidgetProps -> {widgetId, selectedGroupId}
  // Settings: adaptSettings(MyNewWidgetSettings),  // optional gear panel
},
```

That's the only wiring needed. `category` decides the add-widget menu section
(`public` → Public Data, `private` → Private Data, `diagnostics` → Diagnostics
submenu, `module` widgets → Modules; `system` widgets are registered but not in
the menu). `TradingTerminal`, `WidgetMenu`, `WidgetSettingsManager` and
`WidgetSimple` all read the registry — there is no separate component map, enum,
or menu list to update.

If your widget needs a new icon, add it to the curated map in
`src/modules/resolveIcon.tsx` (don't import lucide's full `icons` barrel — it
bloats the bundle).

### 3. Use market data (optional)

If your widget needs market data, use the data provider store:

```typescript
import { useDataProviderStore } from '@/store/dataProviderStore';

const MyNewWidget: React.FC = () => {
  const subscribe = useDataProviderStore(s => s.subscribe);
  const unsubscribe = useDataProviderStore(s => s.unsubscribe);
  const getTrades = useDataProviderStore(s => s.getTrades);

  useEffect(() => {
    const widgetId = 'my-widget-123';
    subscribe(widgetId, 'binance', 'BTC/USDT', 'trades', undefined, 'spot');

    return () => {
      unsubscribe(widgetId, 'binance', 'BTC/USDT', 'trades', undefined, 'spot');
    };
  }, []);

  const trades = getTrades('binance', 'BTC/USDT', 'spot');
  // render trades...
};
```

## Widget-Specific Stores

Some complex widgets have their own dedicated Zustand stores:

| Store | File | Purpose |
|-------|------|---------|
| `chartWidgetStore` | `store/chartWidgetStore.ts` | Chart settings per widget instance |
| `orderBookWidgetStore` | `store/orderBookWidgetStore.ts` | Order book display settings |
| `tradesWidgetStore` | `store/tradesWidgetStore.ts` | Trades feed settings |
| `userBalancesWidgetStore` | `store/userBalancesWidgetStore.ts` | Balance display preferences |
| `userTradingDataWidgetStore` | `store/userTradingDataWidgetStore.ts` | Trading data tab state |
| `placeOrderStore` | `store/placeOrderStore.ts` | Order form live state (form data, validation, estimate) |
| `orderFormWidgetStore` | `store/orderFormWidgetStore.ts` | Persisted Order Form defaults (order type, TIF, post/reduce-only, confirm) |
| `dealsStore` | `store/dealsStore.ts` | Persisted deals, aggregated from real trades |

## Performance Notes

- Widgets with large data sets (trades, orderbook) use **TanStack Virtual** for virtualized scrolling
- Pre-calculate row heights for the virtualizer to avoid layout thrashing
- Use Zustand selectors (`useStore(s => s.field)`) to avoid re-rendering on unrelated state changes
- Subscription deduplication ensures multiple widgets watching the same stream share a single connection

## AssetFeed Mentions widget

`assetfeedMentions` shows, for the coin of the selected group, how many posts mention it per day (bars) and the
[AssetFeed](https://assetfeed.com) sentiment index (line, 0 very bearish to 100 very bullish), plus a badge when
today holds at least twice the usual mentions. The badge needs a usual of at least five mentions per day, so a rise
from one to three mentions shows no badge. If today has no count yet, the widget shows the latest day that has one,
with its date.

- **Key.** The widget asks for an AssetFeed API key on first use. AssetFeed is a paid API: a free account gets
  100 credits a month, and the widget says so next to the key field. The terminal server keeps the key for the signed-in
  user, in the keychain, its database or its memory ([user secrets](configuration.md#user-secrets)), and never sends it
  back. The widget only knows whether a key is set, and offers Replace key and Remove key. A key that an earlier version
  left in the browser's `localStorage` moves to the server once and is deleted there.
- **Calls.** The widget runs the `assetfeed.mentions` command. The server calls
  `GET https://api.assetfeed.com/api/v2/get_chart_data` (`kind=mentions` and `kind=index`) with the user's key. Each
  refresh is two requests. The server keeps an answer for 55 minutes and shares it between widgets of the same user, coin
  and period; the refresh button asks again, at most once a minute. The widget refreshes once an hour and when the user presses its refresh button. AssetFeed updates
  its counts every 15 minutes, but polling at that rate would use up a free key's credits.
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
- **Calls.** `POST /api/exchange/futuresStats` (`{ config, symbol }`, public, no keys) every 15 seconds. The server
  reads ticker, funding rate and open interest in parallel with ccxt. When the funding answer has no interval, the
  server asks `fetchFundingInterval` or measures the gap between the two latest settlements in the funding history,
  and keeps the result for 6 hours. Times in the answer are integer microseconds (`nextFundingUs`, `expiryUs`,
  `asOfUs`).

## News widget and news marks

`news` lists headlines, newest first, with the time, the site and the coins each one names. A click opens the article
in a new tab. The widget is part of the SolidJS client.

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
list changes once a day, after the US close. The widget is part of the SolidJS client.

- **States.** Confirmed, Waiting for confirmation, Getting close and Cancelled, in this order, the latest change first.
  Rules with nothing to say now are folded under a line at the end of the list. Each rule has the day its present state
  began on, and History lists the days it was confirmed or cancelled on in the last 180 days.
- **Which rules.** A group with a pair that follows a US ticker shows the rules of that ticker, and a tab All shows the
  rest (`all: true` in the widget config). A derivative goes by its name (`SPY/USDT:USDT` is `SPY`), a tokenized stock
  by the names exchanges give it (`SPYB/USDT`, `AAPLX/USDT`). `SPX` on a crypto exchange is a memecoin, so the index is
  matched only as `US500` or `SPX500`. With any other pair the widget shows the whole list.
- **How far to trust them.** The line at the bottom names the last closed day. It also says when the rules were never
  tested on real market history (`validated_on: "synthetic"` in the answer).
- **On the chart.** Settings, Marks, Signals marks the days a rule on the pair's ticker was confirmed or cancelled, at the
  candle of that day's US close, for the last 400 days. The marks work on both chart engines, open a card like the news
  marks do, and are off by default (`signals: true` in the widget config).
- **Calls.** The `signals.list` command every 5 minutes. A signal places no order: an agent that acts on one proposes an
  order with `orders_propose`, and the owner confirms it.
- **Server and access.** The server asks the control panel named by `CONTROL_PANEL_URL` (see
  [configuration.md](configuration.md#signals)) with the sign-in token of the user who asks, and the control panel
  decides who may see signals. Without the setting neither the add menu nor the Module Store offers the widget. Demo mode
  serves invented rules.
