import { For, Show, createMemo, createSignal, onSettled } from 'solid-js';
import type { BookLevel } from '@profitmaker/types/contract';
import { askDepthAt, bidDepthAt, buildDepthSeries, compactAmount, type DepthSeries } from './depth';

const BID = 'var(--price-up)';
const ASK = 'var(--price-down)';
const M = { top: 8, right: 48, bottom: 18, left: 4 };

/**
 * Cumulative depth of the book: bids rise to the left of the mid, asks to the
 * right. Steps follow the book exactly: the bid line holds the size you can
 * sell into down to each price, the ask line the size you can buy up to it.
 * Plain SVG; the React client drew it with recharts.
 */
export function DepthChart(props: { bids: readonly BookLevel[]; asks: readonly BookLevel[]; priceDecimals: number; amountDecimals: number }) {
  const series = createMemo(() => buildDepthSeries(props.bids, props.asks));
  return (
    <Show when={series()} fallback={<div class="flex flex-1 items-center justify-center text-sm text-terminal-muted">No depth yet</div>}>
      {(s) => <DepthPlot series={s()} priceDecimals={props.priceDecimals} amountDecimals={props.amountDecimals} />}
    </Show>
  );
}

/** The chart itself; mounted with its box, so it can measure it. */
function DepthPlot(props: { series: DepthSeries; priceDecimals: number; amountDecimals: number }) {
  const series = () => props.series;
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  const [hover, setHover] = createSignal<number | null>(null);
  let box: HTMLDivElement | undefined;
  onSettled(() => {
    if (!box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setSize({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(box);
    return () => ro.disconnect();
  });

  const price = (p: number) => p.toFixed(props.priceDecimals);
  const amount = (a: number) => a.toFixed(props.amountDecimals);
  const plot = createMemo(() => {
    const s = series();
    const { w, h } = size();
    if (!s || w <= M.left + M.right || h <= M.top + M.bottom) return null;
    const pw = w - M.left - M.right;
    const ph = h - M.top - M.bottom;
    const [d0, d1] = s.domain;
    const maxV = Math.max(s.bidTotal, s.askTotal) || 1;
    const x = (p: number) => M.left + ((p - d0) / (d1 - d0)) * pw;
    const y = (v: number) => M.top + ph - (v / maxV) * ph;
    const base = M.top + ph;
    const bids = s.points.filter((p) => p.bid !== undefined);
    const asks = s.points.filter((p) => p.ask !== undefined);
    // stepBefore for bids, stepAfter for asks, closed down to the axis. The
    // deepest step runs on to the window's edge: selling down to any price in
    // the window below the last bid still fills every bid in it.
    let bidPath = '';
    if (bids.length) {
      bidPath = `M${x(d0)},${base} L${x(d0)},${y(bids[0]!.bid!)} L${x(bids[0]!.price)},${y(bids[0]!.bid!)}`;
      for (let i = 1; i < bids.length; i++) bidPath += ` L${x(bids[i - 1]!.price)},${y(bids[i]!.bid!)} L${x(bids[i]!.price)},${y(bids[i]!.bid!)}`;
      bidPath += ` L${x(bids[bids.length - 1]!.price)},${base} Z`;
    }
    let askPath = '';
    if (asks.length) {
      askPath = `M${x(asks[0]!.price)},${base} L${x(asks[0]!.price)},${y(asks[0]!.ask!)}`;
      for (let i = 1; i < asks.length; i++) askPath += ` L${x(asks[i]!.price)},${y(asks[i - 1]!.ask!)} L${x(asks[i]!.price)},${y(asks[i]!.ask!)}`;
      askPath += ` L${x(d1)},${y(asks[asks.length - 1]!.ask!)} L${x(d1)},${base} Z`;
    }
    const half = (d1 - d0) / 2;
    const xTicks = [-2 / 3, -1 / 3, 0, 1 / 3, 2 / 3].map((k) => s.mid + k * half);
    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((k) => k * maxV);
    const invert = (px: number) => d0 + ((px - M.left) / pw) * (d1 - d0);
    return { s, x, y, base, pw, ph, bidPath, askPath, xTicks, yTicks, invert };
  });
  const readout = createMemo(() => {
    const p = plot();
    const hx = hover();
    if (!p || hx === null) return null;
    const at = p.invert(hx);
    if (at < p.s.domain[0] || at > p.s.domain[1]) return null;
    const bid = at <= p.s.mid;
    return { x: hx, price: at, bid, depth: bid ? bidDepthAt(p.s.points, at) : askDepthAt(p.s.points, at) };
  });

  const s = series;
  return (
    <div class="flex min-h-0 flex-1 flex-col" aria-label="Depth chart" data-pm-depth="">
      <div class="flex shrink-0 items-center justify-between gap-2 border-b border-terminal-border px-2 py-1 font-mono text-xs">
        <span style={{ color: BID }}>Bids {amount(s().bidTotal)}</span>
        <span class="text-terminal-muted">Mid {price(s().mid)}</span>
        <span style={{ color: ASK }}>Asks {amount(s().askTotal)}</span>
      </div>
      <div ref={(el) => (box = el)} class="relative min-h-0 flex-1">
        <Show when={plot()}>
          {(p) => (
            <svg
              class="absolute inset-0 h-full w-full"
              onPointerMove={(e) => setHover(e.clientX - e.currentTarget.getBoundingClientRect().left)}
              onPointerLeave={() => setHover(null)}
            >
              <path d={p().bidPath} fill={BID} fill-opacity="0.18" stroke={BID} stroke-width="1.5" />
              <path d={p().askPath} fill={ASK} fill-opacity="0.18" stroke={ASK} stroke-width="1.5" />
              <line x1={p().x(p().s.mid)} x2={p().x(p().s.mid)} y1={M.top} y2={p().base} stroke="var(--muted)" stroke-dasharray="3 3" />
              <line x1={M.left} x2={M.left + p().pw} y1={p().base} y2={p().base} stroke="var(--border)" />
              <line x1={M.left + p().pw} x2={M.left + p().pw} y1={M.top} y2={p().base} stroke="var(--border)" />
              <For each={p().xTicks}>
                {(t) => (
                  <text x={p().x(t)} y={p().base + 13} text-anchor="middle" font-size="10" fill="var(--muted)">
                    {price(t)}
                  </text>
                )}
              </For>
              <For each={p().yTicks}>
                {(t) => (
                  <text x={M.left + p().pw + 4} y={p().y(t) + 3} font-size="10" fill="var(--muted)">
                    {compactAmount(t)}
                  </text>
                )}
              </For>
              <Show when={readout()}>
                {(r) => <line x1={r().x} x2={r().x} y1={M.top} y2={p().base} stroke="var(--muted)" stroke-opacity="0.6" />}
              </Show>
            </svg>
          )}
        </Show>
        <Show when={readout()}>
          {(r) => (
            <div
              class="pointer-events-none absolute top-2 rounded border border-terminal-border bg-terminal-widget px-2 py-1 font-mono text-[11px]"
              style={{ left: `${Math.min(r().x + 8, size().w - 150)}px` }}
            >
              <div class="text-terminal-muted">Price {price(r().price)}</div>
              <div style={{ color: r().bid ? BID : ASK }}>
                {r().bid ? 'Bid depth' : 'Ask depth'} {amount(r().depth)}
              </div>
            </div>
          )}
        </Show>
      </div>
    </div>
  );
}
