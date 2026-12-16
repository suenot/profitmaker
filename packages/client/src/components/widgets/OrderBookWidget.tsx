import React, { useState, useEffect, useMemo, useRef } from 'react';
import { AreaChart as DepthIcon, BookOpen } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { useDataProviderPick, useOrderBookSlice, useActiveSubscriptions } from '../../store/dataProviderSelectors';
import { useOrderBookWidgetsStore } from '../../store/orderBookWidgetStore';
import { widgetSubscriberId } from '../../store/utils/subscribers';
import { useGroupStore } from '../../store/groupStore';
import { OrderBook, OrderBookEntry, MarketType } from '../../types/dataProviders';
import { getAdaptivePriceDecimals } from '../../utils/formatters';
import { useWidgetLook } from '../../hooks/useWidgetLook';
import OrderBookDepthChart from './OrderBookDepthChart';
import type { DepthLevel } from './orderBookDepth';
import { GROUP_MULTIPLIERS, bookTickSize, groupBookSide, stepDecimals, type BookLevel } from './orderBookGrouping';

/** Levels per side read to infer the tick; the top of the book is enough. */
const TICK_SAMPLE_LEVELS = 50;
const formatStep = (step: number): string => step.toFixed(stepDecimals(step));

interface OrderBookWidgetV2Props {
  dashboardId?: string;
  widgetId?: string;
  selectedGroupId?: string;
  initialExchange?: string;
  initialSymbol?: string;
}

const formatVolume = (volume: number): string => {
  if (volume >= 1000000) return (volume / 1000000).toFixed(2) + 'M';
  if (volume >= 1000) return (volume / 1000).toFixed(2) + 'K';
  return volume.toFixed(2);
};

interface BookSideProps {
  side: 'ask' | 'bid';
  entries: any[];
  look: ReturnType<typeof useWidgetLook>;
  showCumulative: boolean;
  maxLevel: { amount: number; depth: number };
  priceDecimals: number;
  amountDecimals: number;
}

/**
 * One side of the book, virtualised. Asks are drawn best price at the bottom.
 * Module-level so its type is stable: declared inside the widget it was a new
 * component on every render, and React remounted the list and its virtualizer
 * on each order book update (#73).
 */
const BookSide = React.memo(function BookSide({
  side,
  entries,
  look,
  showCumulative,
  maxLevel,
  priceDecimals,
  amountDecimals,
}: BookSideProps) {
  const formatPrice = (price: number): string => price.toFixed(priceDecimals);
  const formatAmount = (amount: number): string => amount.toFixed(amountDecimals);
  const parentRef = useRef<HTMLDivElement>(null);
  const rowHeight = look.rowHeight;

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    measureElement: undefined, // Disable dynamic measurement for performance
  });

  const isAsk = side === 'ask';
  const classicRow = isAsk
    ? 'grid grid-cols-3 gap-2 text-xs px-2 py-1 bg-red-50/20 hover:bg-red-50/30 dark:bg-red-900/20 dark:hover:bg-red-900/30 border-l-2 border-red-500 dark:border-red-400'
    : 'grid grid-cols-3 gap-2 text-xs px-2 py-1 bg-green-50/20 hover:bg-green-50/30 dark:bg-green-900/20 dark:hover:bg-green-900/30 border-l-2 border-green-500 dark:border-green-400';
  const classicPrice = isAsk ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400';

  return (
    <div ref={parentRef} className="flex-1 overflow-auto flex flex-col">
      <div
        style={{
          height: virtualizer.getTotalSize(),
          width: '100%',
          position: 'relative',
          flexShrink: 0,
          // Asks sit against the spread, so the best prices meet in the middle.
          marginTop: isAsk && look.book !== 'classic' ? 'auto' : undefined,
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const entry = isAsk ? entries[entries.length - 1 - virtualRow.index] : entries[virtualRow.index];
          const ladderRow = look.book === 'ladder';
          const level = ladderRow ? entry.amount : showCumulative ? entry.cumulative || 0 : entry.amount;
          const max = ladderRow ? maxLevel.amount : maxLevel.depth;
          const share = max > 0 ? Math.min(100, (level / max) * 100) : 0;
          const position: React.CSSProperties = {
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: `${virtualRow.size}px`,
            transform: `translateY(${virtualRow.start}px)`,
          };
          const third = showCumulative ? formatAmount(entry.cumulative || 0) : formatVolume(entry.total);

          if (look.book === 'classic') {
            return (
              <div key={virtualRow.key} style={position} className={classicRow}>
                <div className={`font-mono leading-none ${classicPrice}`}>{formatPrice(entry.price)}</div>
                <div className="font-mono text-right text-terminal-text leading-none">{formatAmount(entry.amount)}</div>
                <div className="font-mono text-right text-terminal-muted leading-none">{third}</div>
              </div>
            );
          }

          const ladder = ladderRow;
          return (
            <div
              key={virtualRow.key}
              style={{
                ...position,
                fontSize: 'var(--row-font)',
                background: ladder ? `var(--book-${side}-zone)` : undefined,
              }}
              className={`grid grid-cols-3 gap-2 items-center px-2 leading-none hover:bg-terminal-accent/60 ${
                ladder ? 'border-b border-terminal-border' : ''
              }`}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0"
                style={{
                  width: `${share}%`,
                  background: ladder ? 'var(--book-volume-bar)' : `var(--book-${side}-bar)`,
                }}
              />
              <div className="relative font-mono" style={{ color: `var(--book-${side}-text)` }}>
                {formatPrice(entry.price)}
              </div>
              <div className="relative font-mono text-right text-terminal-text">{formatAmount(entry.amount)}</div>
              <div className="relative font-mono text-right text-terminal-muted">{third}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

/** Book / Depth switch in the widget title bar (#44). */
export const OrderBookHeaderActions: React.FC<{ widgetId: string }> = ({ widgetId }) => {
  const view = useOrderBookWidgetsStore((s) => s.widgets[widgetId]?.view ?? 'book');
  const updateWidget = useOrderBookWidgetsStore((s) => s.updateWidget);
  const button = (target: 'book' | 'depth', label: string, Icon: typeof BookOpen) => (
    <button
      type="button"
      onClick={() => updateWidget(widgetId, { view: target })}
      className={`p-1 rounded-sm transition-colors ${
        view === target ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:text-terminal-text hover:bg-terminal-widget/50'
      }`}
      title={label}
      aria-label={label}
      aria-pressed={view === target}
    >
      <Icon size={14} />
    </button>
  );
  return (
    <div className="flex items-center gap-0.5">
      {button('book', 'Order book', BookOpen)}
      {button('depth', 'Depth chart', DepthIcon)}
    </div>
  );
};

const OrderBookWidgetV2Inner: React.FC<OrderBookWidgetV2Props> = ({
  dashboardId = 'default',
  widgetId = 'orderbook-widget-v2',
  selectedGroupId,
  initialExchange = 'binance',
  initialSymbol = 'BTC/USDT'
}) => {
  const {
    subscribe,
    unsubscribe,
    initializeOrderBookData,
    activeProviderId
  } = useDataProviderPick('subscribe', 'unsubscribe', 'initializeOrderBookData', 'activeProviderId');

  const { getWidget, updateWidget, setWidgetSettings } = useOrderBookWidgetsStore();
  const { getGroupById, selectedGroupId: globalSelectedGroupId, getTransparentGroup } = useGroupStore();

  const widget = getWidget(widgetId);
  const look = useWidgetLook(widget.look);

  // Resolve the instrument from THIS widget's bound group (selectedGroupId),
  // falling back to the global picker, then the transparent group — identical to
  // Chart and Trades. Reading only the global picker here meant a remote group
  // retarget (PUT /api/groups/:id) moved the chart but left the order book on the
  // old symbol; deriving from the bound group makes the subscription effect below
  // (deps: exchange/symbol/market) resubscribe correctly.
  const currentGroupId = selectedGroupId || globalSelectedGroupId;
  const selectedGroup = currentGroupId ? getGroupById(currentGroupId) : getTransparentGroup();
  const exchange = selectedGroup?.exchange || 'binance';
  const symbol = selectedGroup?.tradingPair || 'BTC/USDT';
  const market = (selectedGroup?.market as MarketType) || 'spot';
  
  // Use widget settings from store
  const {
    displayDepth,
    showCumulative,
    priceDecimals,
    amountDecimals,
    isSubscribed,
    isLoading,
    error
  } = widget;
  // State saved before #43 / #44 has no grouping or view yet.
  const groupMultiplier = widget.groupMultiplier ?? 1;
  const view = widget.view ?? 'book';

  // Get data from store (automatically updated) with market from store
  const rawOrderBook = useOrderBookSlice(exchange, symbol, market);

  // The instrument's tick, read off the book and kept per instrument; it only
  // shrinks as finer gaps show up, so the grouping steps do not jump (#43).
  const instrumentKey = `${exchange}:${symbol}:${market}`;
  const [tickState, setTickState] = useState<{ key: string; tick: number } | null>(null);
  useEffect(() => {
    if (!rawOrderBook?.bids || !rawOrderBook?.asks) return;
    const priceOf = (entry: OrderBookEntry | [number, number]) => (Array.isArray(entry) ? entry[0] : entry?.price);
    const prices = [
      ...(rawOrderBook.bids as (OrderBookEntry | [number, number])[]).slice(0, TICK_SAMPLE_LEVELS),
      ...(rawOrderBook.asks as (OrderBookEntry | [number, number])[]).slice(0, TICK_SAMPLE_LEVELS),
    ].map(priceOf).filter((price): price is number => typeof price === 'number');
    if (prices.length === 0) return;
    setTickState((prev) => {
      const tick = bookTickSize(prices, prev?.key === instrumentKey ? prev.tick : undefined);
      return prev?.key === instrumentKey && prev.tick === tick ? prev : { key: instrumentKey, tick };
    });
  }, [rawOrderBook, instrumentKey]);
  const tickSize = tickState?.key === instrumentKey ? tickState.tick : undefined;
  const groupStep = tickSize !== undefined && groupMultiplier > 1 ? tickSize * groupMultiplier : undefined;
  const activeSubscriptions = useActiveSubscriptions();

  // Check if there's an active subscription for current exchange/symbol/market
  const currentSubscription = activeSubscriptions.find(sub => 
    sub.key.exchange === exchange && 
    sub.key.symbol === symbol && 
    sub.key.dataType === 'orderbook' &&
    sub.key.market === market
  );

  // Processing and formatting orderbook data
  const processedOrderBook = useMemo(() => {
    if (!rawOrderBook) {
      return null;
    }

    try {
      // Check that data is in correct format
      if (!rawOrderBook.bids || !rawOrderBook.asks ||
          !Array.isArray(rawOrderBook.bids) || !Array.isArray(rawOrderBook.asks)) {
        return null;
      }

      const formatEntry = (entry: OrderBookEntry | [number, number]) => {
        // Handle array format [price, amount] from CCXT Pro
        if (Array.isArray(entry)) {
          const [price, amount] = entry;
          if (typeof price !== 'number' || typeof amount !== 'number') {
            return null;
          }
          return {
            price,
            amount,
            total: price * amount
          };
        }

        // Handle object format {price, amount}
        if (!entry || typeof entry.price !== 'number' || typeof entry.amount !== 'number') {
          return null;
        }
        return {
          price: entry.price,
          amount: entry.amount,
          total: entry.price * entry.amount
        };
      };

      const isLevel = (entry: BookLevel | null): entry is BookLevel => Boolean(entry);
      const rawBids = rawOrderBook.bids as (OrderBookEntry | [number, number])[];
      const rawAsks = rawOrderBook.asks as (OrderBookEntry | [number, number])[];

      // Take only needed depth and filter null values. Grouped, the whole book
      // is bucketed first so each shown row holds every level in its range (#43).
      const bids = groupStep
        ? groupBookSide(rawBids.map(formatEntry).filter(isLevel), groupStep, 'bid').slice(0, displayDepth)
        : rawBids.slice(0, displayDepth).map(formatEntry).filter(isLevel);
      const asks = groupStep
        ? groupBookSide(rawAsks.map(formatEntry).filter(isLevel), groupStep, 'ask').slice(0, displayDepth)
        : rawAsks.slice(0, displayDepth).map(formatEntry).filter(isLevel);

    // Add cumulative volumes if needed
    if (showCumulative) {
      let bidsCumulative = 0;
      let asksCumulative = 0;

      bids.forEach(bid => {
        bidsCumulative += bid.amount;
        (bid as any).cumulative = bidsCumulative;
      });

      asks.forEach(ask => {
        asksCumulative += ask.amount;
        (ask as any).cumulative = asksCumulative;
      });
    }

      const result = {
        bids,
        asks,
        timestamp: rawOrderBook.timestamp,
        spread: asks.length > 0 && bids.length > 0 ? asks[0].price - bids[0].price : 0,
        spreadPercent: asks.length > 0 && bids.length > 0
          ? ((asks[0].price - bids[0].price) / bids[0].price) * 100
          : 0
      };

      return result;
    } catch (error) {
      console.error(`❌ [OrderBook-${widgetId}] Error processing orderbook data:`, error);
      return null;
    }
  }, [rawOrderBook, displayDepth, showCumulative, widgetId, groupStep]);

  const effectivePriceDecimals = useMemo(() => {
    // Grouped prices are multiples of the step: print exactly its decimals.
    if (groupStep) return stepDecimals(groupStep);
    if (!processedOrderBook) return priceDecimals;

    return getAdaptivePriceDecimals(
      [
        ...processedOrderBook.asks.map((entry) => entry.price),
        ...processedOrderBook.bids.map((entry) => entry.price),
      ],
      priceDecimals,
    );
  }, [processedOrderBook, priceDecimals, groupStep]);

  // Statistics
  const stats = useMemo(() => {
    if (!processedOrderBook) {
      return { 
        bidVolume: 0, 
        askVolume: 0, 
        bidCount: 0, 
        askCount: 0,
        totalVolume: 0,
        bestBid: 0,
        bestAsk: 0
      };
    }

    const bidVolume = processedOrderBook.bids.reduce((sum, bid) => sum + bid.total, 0);
    const askVolume = processedOrderBook.asks.reduce((sum, ask) => sum + ask.total, 0);
    const bestBid = processedOrderBook.bids.length > 0 ? processedOrderBook.bids[0].price : 0;
    const bestAsk = processedOrderBook.asks.length > 0 ? processedOrderBook.asks[0].price : 0;

    return { 
      bidVolume, 
      askVolume, 
      bidCount: processedOrderBook.bids.length,
      askCount: processedOrderBook.asks.length,
      totalVolume: bidVolume + askVolume,
      bestBid,
      bestAsk
    };
  }, [processedOrderBook]);

  // REST data initialization and WebSocket subscription management.
  // Each run subscribes and its cleanup unsubscribes, so every run must
  // subscribe again (a provider switch re-runs it with the same instrument).
  // `cancelled` stops a run whose cleanup already ran from subscribing late (#71).
  useEffect(() => {
    if (!activeProviderId) {
      return;
    }

    let cancelled = false;
    const subscriberId = widgetSubscriberId(widgetId, dashboardId);

    // Update loading state
    updateWidget(widgetId, { isLoading: true, error: null });

    // Initialize with REST data first
    const initializeData = async () => {
      try {
        await initializeOrderBookData(exchange, symbol, market);
        if (cancelled) return;

        // Start WebSocket subscription for real-time updates
        const subscriptionResult = await subscribe(subscriberId, exchange, symbol, 'orderbook', undefined, market);
        if (cancelled) return;

        if (subscriptionResult.success) {
          updateWidget(widgetId, {
            isSubscribed: true,
            isLoading: false,
            error: null
          });
        } else {
          updateWidget(widgetId, {
            isSubscribed: false,
            isLoading: false,
            error: subscriptionResult.error || 'Subscription failed'
          });
        }

      } catch (error) {
        if (cancelled) return;
        updateWidget(widgetId, {
          isLoading: false,
          error: error instanceof Error ? error.message : 'Failed to load orderbook data'
        });
      }
    };

    initializeData();

    // Cleanup function
    return () => {
      cancelled = true;
      unsubscribe(subscriberId, exchange, symbol, 'orderbook', undefined, market);
    };
  }, [exchange, symbol, market, activeProviderId, widgetId, dashboardId, initializeOrderBookData, subscribe, unsubscribe, updateWidget]);

  const handleSubscribe = async () => {
    if (!activeProviderId) {
      updateWidget(widgetId, { error: 'No active provider' });
      return;
    }

    try {
      updateWidget(widgetId, { isLoading: true, error: null });

      // Initialize with REST data first
      await initializeOrderBookData(exchange, symbol, market);

      // Start WebSocket subscription
      const subscriberId = widgetSubscriberId(widgetId, dashboardId);
      const subscriptionResult = await subscribe(subscriberId, exchange, symbol, 'orderbook', undefined, market);

      if (subscriptionResult.success) {
        updateWidget(widgetId, {
          isSubscribed: true,
          isLoading: false,
          error: null
        });
      } else {
        updateWidget(widgetId, {
          isSubscribed: false,
          isLoading: false,
          error: subscriptionResult.error || 'Subscription failed'
        });
      }
    } catch (error) {
      updateWidget(widgetId, {
        error: error instanceof Error ? error.message : 'Subscription failed',
        isLoading: false,
        isSubscribed: false
      });
    }
  };

  const handleUnsubscribe = () => {
    const subscriberId = widgetSubscriberId(widgetId, dashboardId);
    unsubscribe(subscriberId, exchange, symbol, 'orderbook', undefined, market);
    updateWidget(widgetId, { isSubscribed: false });
  };

  const formatPrice = (price: number): string => {
    return price.toFixed(effectivePriceDecimals);
  };

  const formatTime = (timestamp: number): string => {
    return new Date(timestamp).toLocaleTimeString();
  };

  // Depth chart input: the whole book as sent, not cut to the ladder's depth (#44).
  const depthSides = useMemo(() => {
    if (view !== 'depth' || !rawOrderBook?.bids || !rawOrderBook?.asks) return null;
    const toLevel = (entry: OrderBookEntry | [number, number]): DepthLevel | null => {
      const [price, amount] = Array.isArray(entry) ? entry : [entry?.price, entry?.amount];
      return typeof price === 'number' && typeof amount === 'number' ? { price, amount } : null;
    };
    const isDepthLevel = (level: DepthLevel | null): level is DepthLevel => level !== null;
    return {
      bids: (rawOrderBook.bids as (OrderBookEntry | [number, number])[]).map(toLevel).filter(isDepthLevel),
      asks: (rawOrderBook.asks as (OrderBookEntry | [number, number])[]).map(toLevel).filter(isDepthLevel),
    };
  }, [view, rawOrderBook]);

  // Bars are scaled to the biggest value in view. Depth bars follow the
  // cumulative setting; the ladder's volume bars always show the level size.
  const maxLevel = useMemo(() => {
    if (!processedOrderBook) return { amount: 0, depth: 0 };
    const all = [...processedOrderBook.asks, ...processedOrderBook.bids];
    const amount = Math.max(0, ...all.map((e: any) => e.amount));
    const depth = showCumulative ? Math.max(0, ...all.map((e: any) => e.cumulative || 0)) : amount;
    return { amount, depth };
  }, [processedOrderBook, showCumulative]);

  return (
    <div className="w-full h-full flex flex-col">
      {/* Error display */}
      {error && (
        <div className="text-red-500 bg-red-50 dark:bg-red-950/30 p-3 rounded-lg border border-red-200 dark:border-red-800 text-sm flex-shrink-0">
          {error}
        </div>
      )}

      {!processedOrderBook ? (
        <div className="flex-1 flex items-center justify-center text-terminal-muted">
          <div className="text-center">
            {isLoading
              ? 'Loading orderbook data...'
              : isSubscribed
                ? 'Waiting for data...'
                : 'Subscribe to receive orderbook data'}
          </div>
        </div>
      ) : view === 'depth' && depthSides ? (
        <OrderBookDepthChart
          bids={depthSides.bids}
          asks={depthSides.asks}
          priceDecimals={effectivePriceDecimals}
          amountDecimals={amountDecimals}
        />
      ) : (
        <div className={`flex-1 flex flex-col ${look.book === 'classic' ? 'space-y-1' : ''}`}>
          {/* Headers */}
          <div
            className={`grid grid-cols-3 gap-2 font-medium text-terminal-muted px-2 border-b border-terminal-border ${
              look.book === 'classic' ? 'text-xs py-1' : 'items-center'
            }`}
            style={look.book === 'classic' ? undefined : { fontSize: 'var(--row-font)', height: look.rowHeight }}
          >
            <div className="flex items-center gap-1 min-w-0">
              <span>Price</span>
              {tickSize !== undefined && (
                <select
                  aria-label="Price grouping"
                  title="Price grouping"
                  value={groupMultiplier}
                  onChange={(e) => updateWidget(widgetId, { groupMultiplier: Number(e.target.value) })}
                  className="min-w-0 cursor-pointer rounded border border-terminal-border bg-transparent px-0.5 font-mono text-terminal-muted outline-none hover:text-terminal-text"
                  style={{ fontSize: 'inherit' }}
                >
                  {GROUP_MULTIPLIERS.map((m) => (
                    <option key={m} value={m} className="bg-terminal-widget text-terminal-text">
                      {formatStep(tickSize * m)}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="text-right">Volume</div>
            <div className="text-right">{showCumulative ? 'Cumul.' : 'Total'}</div>
          </div>

          {/* Asks (sells) - top - Virtualized */}
          <BookSide side="ask" entries={processedOrderBook.asks} look={look} showCumulative={showCumulative} maxLevel={maxLevel} priceDecimals={effectivePriceDecimals} amountDecimals={amountDecimals} />

          {/* Spread */}
          {look.book === 'classic' ? (
            <div className="bg-terminal-accent p-2 text-center border-y border-terminal-border flex-shrink-0">
              <div className="text-xs text-terminal-text">Spread: {formatPrice(processedOrderBook.spread)}</div>
              <div className="text-xs text-terminal-muted">({processedOrderBook.spreadPercent.toFixed(4)}%)</div>
            </div>
          ) : (
            <div
              className="flex flex-shrink-0 items-center justify-center gap-2 border-y border-terminal-border bg-terminal-accent font-mono"
              style={{ height: look.rowHeight, fontSize: 'var(--row-font)' }}
            >
              <span className="text-terminal-text">{formatPrice(processedOrderBook.spread)}</span>
              <span className="text-terminal-muted">{processedOrderBook.spreadPercent.toFixed(4)}%</span>
            </div>
          )}

          {/* Bids (buys) - bottom - Virtualized */}
          <BookSide side="bid" entries={processedOrderBook.bids} look={look} showCumulative={showCumulative} maxLevel={maxLevel} priceDecimals={effectivePriceDecimals} amountDecimals={amountDecimals} />
        </div>
      )}
    </div>
  );
};

export const OrderBookWidgetV2: React.FC<OrderBookWidgetV2Props> = (props) => {
  return (
    <ErrorBoundary>
      <OrderBookWidgetV2Inner {...props} />
    </ErrorBoundary>
  );
};
