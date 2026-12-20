import { describe, expect, it } from 'vitest';
import type { Trade } from '@profitmaker/types/contract';
import { autoPriceStep, buildFootprintCandles, formatVolume, niceStep, stepDecimals } from './aggregate';
import { FOOTPRINT_DEFAULTS, readFootprintConfig } from './config';
import { drawFootprint, type FootprintColors } from './draw';

const trade = (ts_us: number, price: number, amount: number, side: 'buy' | 'sell'): Trade => ({ id: `${ts_us}-${price}-${side}`, ts_us, price, amount, side }) as Trade;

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
  it('scales with the traded range, not the absolute price', () => {
    expect(autoPriceStep([trade(1, 0.5, 1, 'buy'), trade(2, 0.86, 1, 'buy')])).toBeLessThan(1);
    expect(autoPriceStep([trade(1, 50_000, 1, 'buy'), trade(2, 86_000, 1, 'buy')])).toBeGreaterThan(100);
    expect(autoPriceStep([trade(1, 100, 1, 'buy'), trade(2, 100, 2, 'sell')])).toBeGreaterThan(0);
    // A flat sub-cent tape gets a step of its own size, not 0.0005.
    const tiny = autoPriceStep([trade(1, 0.00001234, 1, 'buy'), trade(2, 0.00001234, 1, 'sell')]);
    expect(tiny).toBeGreaterThan(0);
    expect(tiny).toBeLessThan(0.00001234);
    expect(buildFootprintCandles([trade(1, 0.00001234, 1, 'buy')], 60_000_000, tiny, 10)[0]!.levels[0]!.price).toBeGreaterThan(0);
    expect(autoPriceStep([])).toBe(0);
  });
});

describe('buildFootprintCandles', () => {
  const tf = 60_000_000;

  it('splits volume by aggressor: buys are ask volume, sells are bid volume', () => {
    const candles = buildFootprintCandles([trade(0, 100, 3, 'buy'), trade(1_000_000, 100, 2, 'sell')], tf, 1, 10);
    expect(candles).toHaveLength(1);
    expect(candles[0]!.levels).toEqual([{ price: 100, ask: 3, bid: 2 }]);
  });

  it('buckets by time and by price', () => {
    const candles = buildFootprintCandles([trade(0, 100, 1, 'buy'), trade(10, 100.4, 1, 'buy'), trade(20, 102, 1, 'sell'), trade(tf + 5, 100, 1, 'buy')], tf, 1, 10);
    expect(candles).toHaveLength(2);
    expect(candles[0]!.levels.map((l) => l.price)).toEqual([100, 102]);
    expect(candles[0]!.levels[0]!.ask).toBe(2);
    expect(candles[1]!.levels).toHaveLength(1);
  });

  it('derives OHLC from the trades in time order', () => {
    const candles = buildFootprintCandles([trade(30, 101, 1, 'buy'), trade(10, 100, 1, 'buy'), trade(20, 105, 1, 'sell')], tf, 1, 10);
    expect(candles[0]).toMatchObject({ open: 100, close: 101, high: 105, low: 100 });
  });

  it('keeps only the newest maxCandles buckets', () => {
    const candles = buildFootprintCandles(Array.from({ length: 5 }, (_, i) => trade(i * tf, 100 + i, 1, 'buy')), tf, 1, 2);
    expect(candles.map((c) => c.time_us)).toEqual([3 * tf, 4 * tf]);
  });

  it('returns nothing without a usable step or tape', () => {
    expect(buildFootprintCandles([], tf, 1, 10)).toEqual([]);
    expect(buildFootprintCandles([trade(0, 100, 1, 'buy')], tf, 0, 10)).toEqual([]);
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
    expect(readFootprintConfig({ timeframe: '5s', stepMultiplier: 5, mode: 'profile', imbalanceRatio: 0, maxCandles: 99, showPOC: false })).toEqual({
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
  const texts: { text: string; fill: string }[] = [];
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
    fillText(text: string) {
      texts.push({ text, fill: String(ctx.fillStyle) });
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
    drawFootprint(ctx, { width: 600, height: 360, candles: [candle], mode: 'numbers', imbalanceRatio: 3, showPOC: false, showDelta: false, step: 0.05, priceDecimals: 2, colors, volume: formatVolume, time: () => '' });
    expect(strokes).toContain('rgba(1,2,3,0.9)');
  });

  it('writes volumes, the delta in the price colors and times from the caller', () => {
    const tf = 60_000_000;
    const candles = buildFootprintCandles([trade(0, 100, 0.003, 'buy'), trade(1, 100, 0.001, 'sell'), trade(tf, 101, 0.002, 'sell')], tf, 1, 10);
    const { ctx, texts } = recorder();
    drawFootprint(ctx, {
      width: 600,
      height: 360,
      candles,
      mode: 'numbers',
      imbalanceRatio: 3,
      showPOC: true,
      showDelta: true,
      step: 1,
      priceDecimals: 1,
      colors,
      volume: formatVolume,
      time: (us) => `t${us / tf}`,
    });
    const shown = texts.map((t) => t.text);
    expect(shown).toEqual(expect.arrayContaining(['0.001', '0.003', '+0.002', '-0.002', 't0', 't1', '101.0', '100.0']));
    expect(texts.find((t) => t.text === '+0.002')!.fill).toBe('rgba(1,2,3,0.95)');
    expect(texts.find((t) => t.text === '-0.002')!.fill).toBe('rgba(4,5,6,0.95)');
  });
});
