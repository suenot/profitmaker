import { describe, expect, it } from 'vitest';
import type { FootprintBar } from '@profitmaker/types/contract';
import { autoPriceStep, buildFootprintCandles, formatVolume, niceStep, stepDecimals } from './aggregate';
import { FOOTPRINT_DEFAULTS, readFootprintConfig } from './config';
import { drawFootprint, type FootprintColors } from './draw';

const MIN = 60_000_000;
/** A one-minute bar out of [price, sold into the bid, bought from the ask]. */
const bar = (minute: number, ...levels: Array<[number, number, number]>): FootprintBar => {
  const prices = levels.map((l) => l[0]);
  return { ts_us: minute * MIN, open: Math.min(...prices), high: Math.max(...prices), low: Math.min(...prices), close: Math.max(...prices), trades: levels.length, levels } as FootprintBar;
};

describe('niceStep', () => {
  it('snaps to 1/2/5 × 10^n and never returns a zero or negative step', () => {
    expect(niceStep(0.9)).toBe(1);
    expect(niceStep(1.4)).toBe(2);
    expect(niceStep(3)).toBe(5);
    expect(niceStep(7)).toBe(10);
    expect(niceStep(0.026)).toBeCloseTo(0.05, 10);
    expect(niceStep(0)).toBe(1);
    expect(niceStep(-5)).toBe(1);
  });
});

describe('autoPriceStep', () => {
  it('scales with the range on screen, not the absolute price', () => {
    expect(autoPriceStep([bar(0, [0.5, 1, 1], [0.673, 1, 1], [0.86, 1, 1])], 0.001)).toBeCloseTo(0.01, 10);
    expect(autoPriceStep([bar(0, [50_000, 1, 1]), bar(1, [67_301, 1, 1], [86_000, 1, 1])], 1)).toBe(1000);
    expect(autoPriceStep([], 1)).toBe(0);
    expect(autoPriceStep([], null)).toBe(0);
  });

  it('takes the level of the server when only one price traded', () => {
    expect(autoPriceStep([bar(0, [0.00001234, 1, 1])], 0.00000001)).toBe(0.00000001);
    expect(buildFootprintCandles([bar(0, [0.00001234, 1, 1])], 0.00000001)[0]!.levels[0]!.price).toBeCloseTo(0.00001234, 12);
  });

  it('never goes below the price step of the exchange, so neighbors stay neighbors', () => {
    // A coin quoted in 0.01, on a grid of 0.001 and with a range of 0.05: 36 rows would mean 0.002.
    const bars = [bar(0, [125.01, 1, 1], [125.02, 1, 1], [125.03, 1, 1]), bar(1, [125.04, 1, 1], [125.06, 1, 1])];
    expect(autoPriceStep(bars, 0.001)).toBeCloseTo(0.01, 10);
    // Quoted in 0.25: a coarser step is a whole number of those.
    const quarter = Array.from({ length: 80 }, (_, i): [number, number, number] => [4000 + i * 0.25, 1, 1]);
    expect(autoPriceStep([bar(0, ...quarter.slice(0, 10))], 0.01)).toBeCloseTo(0.25, 10);
    expect(autoPriceStep([bar(0, ...quarter)], 0.01)).toBeCloseTo(1, 10);
    // Quoted in 0.2: 0.5 would hold two prices in one row and three in the next.
    const fifth = Array.from({ length: 80 }, (_, i): [number, number, number] => [100 + i * 0.2, 1, 1]);
    expect(autoPriceStep([bar(0, ...fifth)], 0.01)).toBeCloseTo(1, 10);
  });
});

describe('buildFootprintCandles', () => {
  it('adds up levels that fall into one row, low to high', () => {
    const [candle] = buildFootprintCandles([bar(0, [102, 1, 0], [100, 2, 3], [100.4, 0.5, 1])], 1);
    expect(candle!.levels).toEqual([{ price: 100, bid: 2.5, ask: 4 }, { price: 102, bid: 1, ask: 0 }]);
    expect(candle).toMatchObject({ time_us: 0, open: 100, high: 102, low: 100, close: 102 });
  });

  it('returns nothing without a usable step or bars', () => {
    expect(buildFootprintCandles([], 1)).toEqual([]);
    expect(buildFootprintCandles([bar(0, [100, 1, 1])], 0)).toEqual([]);
  });
});

describe('footprint numbers', () => {
  it('prints crypto volumes with the digits they carry, not 0', () => {
    expect(formatVolume(0)).toBe('0');
    expect(formatVolume(0.0026)).toBe('0.0026');
    expect(formatVolume(0.012345)).toBe('0.012');
    expect(formatVolume(-0.0004)).toBe('-0.0004');
    expect(formatVolume(1.5)).toBe('1.5');
    expect(formatVolume(12.345)).toBe('12.35');
    expect(formatVolume(812.5)).toBe('813');
    expect(formatVolume(12_345)).toBe('12.35K');
    expect(formatVolume(2_500_000)).toBe('2.50M');
  });

  it('gives the ladder the decimals of its step', () => {
    expect(stepDecimals(5)).toBe(1);
    expect(stepDecimals(50)).toBe(0);
    expect(stepDecimals(0.05)).toBe(2);
    expect(stepDecimals(0.0005)).toBe(4);
    expect(stepDecimals(0)).toBe(2);
  });

  it('reads the saved settings over the defaults', () => {
    expect(readFootprintConfig(undefined)).toEqual(FOOTPRINT_DEFAULTS);
    expect(readFootprintConfig({ timeframe: '5s', stepMultiplier: 5, mode: 'profile', imbalanceRatio: 0, imbalanceMinShare: 101, maxCandles: 99, showPOC: false })).toEqual({
      ...FOOTPRINT_DEFAULTS,
      timeframe: '5s',
      stepMultiplier: 5,
      mode: 'profile',
      showPOC: false,
    });
  });
});

/** A 2D context that records what was written and in which fill color. */
function recorder() {
  const texts: { text: string; fill: string; x: number }[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: '',
    textAlign: '',
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    /** A character is 6 px wide, as in the real font at 10 px. */
    measureText: (text: string) => ({ width: text.length * 6 }),
    fillText(text: string, x: number) {
      texts.push({ text, fill: String(ctx.fillStyle), x });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts };
}

const colors: FootprintColors = { text: '#ffffff', muted: '#999999', border: '#333333', accent: '#444444', up: '1,2,3', down: '4,5,6' };

describe('drawFootprint', () => {
  it('finds the diagonal neighbor on a float step', () => {
    const strokes: string[] = [];
    const { ctx } = recorder();
    (ctx as unknown as { strokeRect: () => void }).strokeRect = () => strokes.push(String(ctx.strokeStyle));
    const candle = { time_us: 0, open: 0.1, high: 0.15, low: 0.1, close: 0.15, levels: [{ price: 0.1, bid: 1, ask: 0 }, { price: 3 * 0.05, bid: 0, ask: 10 }] };
    drawFootprint(ctx, { width: 600, height: 360, candles: [candle], mode: 'numbers', imbalanceRatio: 3, imbalanceMinShare: 3, showPOC: false, showDelta: false, step: 0.05, priceDecimals: 2, colors, volume: formatVolume, time: () => '' });
    expect(strokes).toContain('rgba(1,2,3,0.9)');
  });

  it('outlines a cell only when it holds its share of the candle volume', () => {
    const outlined = (imbalanceMinShare: number) => {
      const buys: number[] = [];
      const { ctx } = recorder();
      (ctx as unknown as { strokeRect: (x: number, y: number) => void }).strokeRect = (_x, y) => {
        if (String(ctx.strokeStyle) === 'rgba(1,2,3,0.9)') buys.push(Math.floor(y / 16));
      };
      // Nothing sold below any of them: the rows bought 1, 4 and 95 of 100.
      const candles = buildFootprintCandles([bar(0, [100, 0, 0], [101, 0, 1], [102, 0, 4], [103, 0, 95])], 1);
      drawFootprint(ctx, { width: 600, height: 360, candles, mode: 'numbers', imbalanceRatio: 3, imbalanceMinShare, showPOC: false, showDelta: false, step: 1, priceDecimals: 1, colors, volume: formatVolume, time: () => '' });
      return buys.sort();
    };
    expect(outlined(0)).toEqual([0, 1, 2]); // rows from the top: 103, 102, 101
    expect(outlined(3)).toEqual([0, 1]);
    expect(outlined(5)).toEqual([0]);
  });

  it('writes volumes, the delta in the price colors and times from the caller', () => {
    const candles = buildFootprintCandles([bar(0, [100, 0.001, 0.003]), bar(1, [101, 0.002, 0])], 1);
    const { ctx, texts } = recorder();
    drawFootprint(ctx, {
      width: 600,
      height: 360,
      candles,
      mode: 'numbers',
      imbalanceRatio: 3,
      imbalanceMinShare: 3,
      showPOC: true,
      showDelta: true,
      step: 1,
      priceDecimals: 1,
      colors,
      volume: formatVolume,
      time: (us) => `t${us / MIN}`,
    });
    const shown = texts.map((t) => t.text);
    expect(shown).toEqual(expect.arrayContaining(['0.001', '0.003', '+0.002', '-0.002', 't0', 't1', '101.0', '100.0']));
    expect(texts.find((t) => t.text === '+0.002')!.fill).toBe('rgba(1,2,3,0.95)');
    expect(texts.find((t) => t.text === '-0.002')!.fill).toBe('rgba(4,5,6,0.95)');
  });

  it('labels every candle while there is room and lets the labels go before they run into each other', () => {
    const labels = (count: number, width = 1100) => {
      const candles = buildFootprintCandles(Array.from({ length: count }, (_, i) => bar(i, [100, 1, 2])), 1);
      const { ctx, texts } = recorder();
      drawFootprint(ctx, { width, height: 360, candles, mode: 'numbers', imbalanceRatio: 3, imbalanceMinShare: 3, showPOC: true, showDelta: true, step: 1, priceDecimals: 1, colors, volume: (v) => `v${v}`, time: (us) => `12:00:${String(us / MIN).padStart(2, '0')}` });
      const of = (start: string) => texts.filter((t) => t.text.startsWith(start));
      return { times: of('12:00:'), volumes: of('v'), deltas: of('+') };
    };
    const few = labels(12);
    expect([few.times.length, few.volumes.length, few.deltas.length]).toEqual([12, 24, 12]);
    // A new widget is 820 px wide, its canvas 794.
    const byDefault = labels(12, 794);
    expect([byDefault.times.length, byDefault.volumes.length, byDefault.deltas.length]).toEqual([12, 24, 12]);
    const many = labels(60);
    const last = many.times.at(-1)!;
    expect(last.x + 24).toBeLessThanOrEqual(1100); // half of eight characters
    expect(Number(last.text.slice(-2))).toBeGreaterThan(55);
    expect(many.times.length).toBeGreaterThan(5);
    for (let i = 1; i < many.times.length; i++) expect(many.times[i]!.x - many.times[i - 1]!.x).toBeGreaterThan(8 * 6);
    expect([many.volumes.length, many.deltas.length]).toEqual([0, 0]);
  });
});
