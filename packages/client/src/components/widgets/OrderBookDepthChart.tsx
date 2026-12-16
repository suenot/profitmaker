import React, { useMemo } from 'react';
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { buildDepthSeries, type DepthLevel } from './orderBookDepth';

interface OrderBookDepthChartProps {
  bids: DepthLevel[];
  asks: DepthLevel[];
  priceDecimals: number;
  amountDecimals: number;
}

const BID = 'hsl(var(--terminal-positive))';
const ASK = 'hsl(var(--terminal-negative))';

const compact = (value: number): string => {
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + 'M';
  if (value >= 1_000) return (value / 1_000).toFixed(1) + 'K';
  return value.toPrecision(3).replace(/\.?0+$/, '');
};

/**
 * Cumulative depth of the book (#44): bids rise to the left of the mid, asks to
 * the right. Steps follow the book exactly: the bid line holds the size you can
 * sell into down to each price, the ask line the size you can buy up to it.
 */
const OrderBookDepthChart: React.FC<OrderBookDepthChartProps> = ({ bids, asks, priceDecimals, amountDecimals }) => {
  const series = useMemo(() => buildDepthSeries(bids, asks), [bids, asks]);

  if (!series) {
    return <div className="flex flex-1 items-center justify-center text-terminal-muted text-sm">No depth yet</div>;
  }

  const price = (p: number) => p.toFixed(priceDecimals);
  const amount = (a: number) => a.toFixed(amountDecimals);
  // Ticks at the mid and a third and two thirds out on each side: the window's
  // own edges would be clipped by the plot border.
  const half = (series.domain[1] - series.domain[0]) / 2;
  const ticks = [-2 / 3, -1 / 3, 0, 1 / 3, 2 / 3].map((k) => series.mid + k * half);

  return (
    <div className="flex flex-1 min-h-0 flex-col" aria-label="Depth chart">
      <div className="flex flex-shrink-0 items-center justify-between gap-2 px-2 py-1 text-xs font-mono border-b border-terminal-border">
        <span style={{ color: BID }}>Bids {amount(series.bidTotal)}</span>
        <span className="text-terminal-muted">Mid {price(series.mid)}</span>
        <span style={{ color: ASK }}>Asks {amount(series.askTotal)}</span>
      </div>
      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={series.points} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
            <XAxis
              dataKey="price"
              type="number"
              domain={series.domain}
              allowDataOverflow
              tickFormatter={price}
              ticks={ticks}
              interval={0}
              tick={{ fontSize: 10, fill: 'hsl(var(--terminal-muted))' }}
              stroke="hsl(var(--terminal-border))"
            />
            <YAxis
              orientation="right"
              width={44}
              tickFormatter={compact}
              tick={{ fontSize: 10, fill: 'hsl(var(--terminal-muted))' }}
              stroke="hsl(var(--terminal-border))"
            />
            <Tooltip
              isAnimationActive={false}
              labelFormatter={(p) => `Price ${price(Number(p))}`}
              formatter={(value: number, name: string) => [amount(value), name === 'bid' ? 'Bid depth' : 'Ask depth']}
              contentStyle={{
                background: 'hsl(var(--terminal-widget))',
                border: '1px solid hsl(var(--terminal-border))',
                fontSize: 11,
              }}
            />
            <ReferenceLine x={series.mid} stroke="hsl(var(--terminal-muted))" strokeDasharray="3 3" />
            <Area
              dataKey="bid"
              type="stepBefore"
              stroke={BID}
              fill={BID}
              fillOpacity={0.18}
              isAnimationActive={false}
              connectNulls={false}
            />
            <Area
              dataKey="ask"
              type="stepAfter"
              stroke={ASK}
              fill={ASK}
              fillOpacity={0.18}
              isAnimationActive={false}
              connectNulls={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default OrderBookDepthChart;
