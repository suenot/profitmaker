import type { FootprintCandle, FootprintLevel } from './aggregate';

/**
 * Draws the footprint (React: charts/Footprint, ported from the
 * ui-profitmaker-cc library): per candle and price level the bid and ask
 * volume, diagonal imbalances, the point of control and a delta row.
 */

export interface FootprintColors {
  text: string;
  muted: string;
  border: string;
  /** Outline of the point of control. */
  accent: string;
  /** Buy side as "r,g,b". */
  up: string;
  /** Sell side as "r,g,b". */
  down: string;
}

export interface FootprintDrawOptions {
  width: number;
  height: number;
  candles: readonly FootprintCandle[];
  mode: 'numbers' | 'profile';
  imbalanceRatio: number;
  /** Percent of the candle's volume a cell needs to count as an imbalance. */
  imbalanceMinShare: number;
  showPOC: boolean;
  showDelta: boolean;
  step: number;
  priceDecimals: number;
  colors: FootprintColors;
  volume: (v: number) => string;
  time: (time_us: number) => string;
}

const COL_WIDTH = 110;
const ROW_HEIGHT = 16;
const PRICE_GUTTER = 56;
const AXIS_HEIGHT = 18;
const DELTA_HEIGHT = 18;
/** Long volumes are squeezed into their cell; in a cell narrower than this none is readable, and only the shading stays. */
const MIN_VOLUME_WIDTH = 24;
/** The same for a candle's delta. */
const MIN_DELTA_WIDTH = 40;
/** Room between two time labels. */
const TIME_GAP = 8;

export function drawFootprint(ctx: CanvasRenderingContext2D, o: FootprintDrawOptions): void {
  const { width, height, candles, colors } = o;
  ctx.clearRect(0, 0, width, height);
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'middle';
  if (candles.length === 0) return;
  const up = (a: number) => `rgba(${colors.up},${a})`;
  const down = (a: number) => `rgba(${colors.down},${a})`;

  // One price grid for all candles, so rows line up.
  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of candles)
    for (const l of c.levels) {
      if (l.price < minPrice) minPrice = l.price;
      if (l.price > maxPrice) maxPrice = l.price;
    }
  const step = o.step;
  const rowCount = Math.max(1, Math.round((maxPrice - minPrice) / step) + 1);
  const cw = Math.min(COL_WIDTH, (width - PRICE_GUTTER) / candles.length);
  const showDelta = o.showDelta && cw >= MIN_DELTA_WIDTH;
  const deltaH = showDelta ? DELTA_HEIGHT : 0;
  const plotHeight = height - AXIS_HEIGHT - deltaH;
  const rh = Math.min(ROW_HEIGHT, plotHeight / rowCount);
  const half = (cw - 2) / 2;
  // As many candles carry their time as have room for it, counted from the newest one whose label is not cut by the edge.
  const timeWidth = ctx.measureText(o.time(candles[candles.length - 1]!.time_us)).width;
  const timeEvery = Math.max(1, Math.ceil((timeWidth + TIME_GAP) / cw));
  const lastTimed = candles.length - 1 - Math.max(0, Math.ceil((timeWidth / cw - 1) / 2));
  const rowY = (price: number) => Math.round((maxPrice - price) / step) * rh;

  // The busiest side of any level sets the cell shading.
  let maxVol = 0;
  for (const c of candles) for (const l of c.levels) maxVol = Math.max(maxVol, l.bid, l.ask);
  maxVol = maxVol || 1;
  const intensity = (v: number) => 0.08 + 0.55 * Math.min(1, v / maxVol);

  candles.forEach((candle, ci) => {
    const x0 = PRICE_GUTTER + ci * cw;
    const bidX = x0 + 1;
    const askX = x0 + 1 + half;

    // Point of control: the level with the most volume in this candle.
    let pocPrice = candle.levels[0]?.price;
    let pocVol = -1;
    let volume = 0;
    for (const l of candle.levels) {
      const t = l.bid + l.ask;
      volume += t;
      if (t > pocVol) {
        pocVol = t;
        pocPrice = l.price;
      }
    }
    // Levels by step index: prices are float multiples of the step, so
    // price ± step can miss its neighbor (0.15000000000000002 - 0.05).
    const index = (price: number) => Math.round(price / step);
    const byIndex = new Map<number, FootprintLevel>();
    for (const l of candle.levels) byIndex.set(index(l.price), l);
    // Buy imbalance against the bid one level down, sell imbalance against the ask one level up.
    // Anything is many times nothing, so a cell also has to hold its share of the candle's volume.
    const enough = (volume * o.imbalanceMinShare) / 100;
    const outweighs = (mine: number, opposite: number) => mine >= enough && mine >= o.imbalanceRatio * Math.max(1e-9, opposite);
    const imbalances = (l: FootprintLevel) => {
      const below = byIndex.get(index(l.price) - 1);
      const above = byIndex.get(index(l.price) + 1);
      return {
        buy: below ? outweighs(l.ask, below.bid) : false,
        sell: above ? outweighs(l.bid, above.ask) : false,
      };
    };

    if (o.mode === 'profile') {
      // A divergent volume profile per candle: bid to the left, ask to the right.
      let maxSide = 0;
      for (const l of candle.levels) maxSide = Math.max(maxSide, l.bid, l.ask);
      maxSide = maxSide || 1;
      const center = x0 + cw / 2;
      const maxBar = cw / 2 - 2;
      for (const l of candle.levels) {
        const y = rowY(l.price);
        const imb = imbalances(l);
        const bidLen = (l.bid / maxSide) * maxBar;
        const askLen = (l.ask / maxSide) * maxBar;
        ctx.fillStyle = down(imb.sell ? 1 : 0.8);
        ctx.fillRect(center - bidLen, y + 1, bidLen, rh - 2);
        ctx.fillStyle = up(imb.buy ? 1 : 0.8);
        ctx.fillRect(center, y + 1, askLen, rh - 2);
        if (o.showPOC && l.price === pocPrice) {
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x0 + 1.5, y + 0.5, cw - 3, rh - 2);
        }
      }
      ctx.strokeStyle = candle.close >= candle.open ? up(0.65) : down(0.65);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(center + 0.5, rowY(candle.high));
      ctx.lineTo(center + 0.5, rowY(candle.low) + rh);
      ctx.stroke();
    } else {
      for (const l of candle.levels) {
        const y = rowY(l.price);
        const imb = imbalances(l);
        ctx.fillStyle = down(intensity(l.bid));
        ctx.fillRect(bidX, y, half, rh - 1);
        ctx.fillStyle = up(intensity(l.ask));
        ctx.fillRect(askX, y, half, rh - 1);
        if (imb.sell) {
          ctx.strokeStyle = down(0.9);
          ctx.lineWidth = 1;
          ctx.strokeRect(bidX + 0.5, y + 0.5, half - 1, rh - 2);
        }
        if (imb.buy) {
          ctx.strokeStyle = up(0.9);
          ctx.lineWidth = 1;
          ctx.strokeRect(askX + 0.5, y + 0.5, half - 1, rh - 2);
        }
        if (rh >= 11 && half >= MIN_VOLUME_WIDTH) {
          ctx.fillStyle = colors.muted;
          ctx.textAlign = 'center';
          ctx.fillText(o.volume(l.bid), bidX + half / 2, y + rh / 2, half - 1);
          ctx.fillStyle = colors.text;
          ctx.fillText(o.volume(l.ask), askX + half / 2, y + rh / 2, half - 1);
        }
        if (o.showPOC && l.price === pocPrice) {
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(bidX + 0.5, y + 0.5, cw - 3, rh - 2);
        }
      }
      // A thin OHLC marker at the right edge of the column.
      const markX = x0 + cw - 2;
      ctx.strokeStyle = candle.close >= candle.open ? up(0.9) : down(0.9);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(markX, rowY(candle.high));
      ctx.lineTo(markX, rowY(candle.low) + rh);
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(markX, rowY(Math.max(candle.open, candle.close)));
      ctx.lineTo(markX, rowY(Math.min(candle.open, candle.close)) + rh);
      ctx.stroke();
    }

    if (showDelta) {
      let bidSum = 0;
      let askSum = 0;
      for (const l of candle.levels) {
        bidSum += l.bid;
        askSum += l.ask;
      }
      const delta = askSum - bidSum;
      ctx.fillStyle = delta >= 0 ? up(0.95) : down(0.95);
      ctx.textAlign = 'center';
      ctx.fillText(`${delta >= 0 ? '+' : ''}${o.volume(delta)}`, x0 + cw / 2, plotHeight + deltaH / 2, cw - 2);
    }

    if (ci <= lastTimed && (lastTimed - ci) % timeEvery === 0) {
      ctx.fillStyle = colors.muted;
      ctx.textAlign = 'center';
      ctx.fillText(o.time(candle.time_us), x0 + cw / 2, height - AXIS_HEIGHT / 2);
    }
  });

  // Price labels on the left.
  ctx.fillStyle = colors.muted;
  ctx.textAlign = 'right';
  const labelEvery = Math.max(1, Math.ceil(14 / rh));
  for (let i = 0; i < rowCount; i += labelEvery) ctx.fillText((maxPrice - i * step).toFixed(o.priceDecimals), PRICE_GUTTER - 6, i * rh + rh / 2);

  ctx.strokeStyle = colors.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PRICE_GUTTER, 0);
  ctx.lineTo(PRICE_GUTTER, plotHeight + deltaH);
  ctx.moveTo(0, plotHeight + 0.5);
  ctx.lineTo(width, plotHeight + 0.5);
  if (deltaH) {
    ctx.moveTo(0, plotHeight + deltaH + 0.5);
    ctx.lineTo(width, plotHeight + deltaH + 0.5);
  }
  ctx.stroke();
}
