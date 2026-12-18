import type { TimestampUs, Trade } from '../contract/trade';

/** [time ms, open, high, low, close, volume], the night-vision OHLCV row. */
export type Candle = [number, number, number, number, number, number];

function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic demo trades with integer µs timestamps. */
export function demoTrades(count: number, seed = 42, startUs = 1_766_000_000_000_000): Trade[] {
  const rnd = prng(seed);
  const out: Trade[] = [];
  let price = 100_000;
  let ts = startUs;
  for (let i = 0; i < count; i++) {
    price = Math.max(1, price + (rnd() - 0.5) * 20);
    ts += 1 + Math.floor(rnd() * 5000);
    out.push({
      id: `t${i}`,
      ts_us: ts as TimestampUs,
      ts_precision: 'us',
      side: rnd() < 0.5 ? 'buy' : 'sell',
      price: Math.round(price * 100) / 100,
      amount: Math.round(rnd() * 1e5) / 1e5 + 0.00001,
    });
  }
  return out;
}

/** Deterministic one-minute candles. */
export function demoCandles(count: number, seed = 7, startMs = 1_766_000_000_000): Candle[] {
  const rnd = prng(seed);
  const out: Candle[] = [];
  let close = 100_000;
  for (let i = 0; i < count; i++) {
    const open = close;
    close = Math.max(1, open + (rnd() - 0.5) * 400);
    const high = Math.max(open, close) + rnd() * 150;
    const low = Math.min(open, close) - rnd() * 150;
    out.push([startMs + i * 60_000, open, high, low, close, Math.round(rnd() * 500)]);
  }
  return out;
}
