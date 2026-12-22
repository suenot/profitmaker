import { describe, expect, it } from 'bun:test';
import { US_PER_DAY, frozenClock } from '../src/clock';
import { demoMentions } from '../src/mentions';
import { NOW } from './helpers';

const read = (coin = 'BTC', days = 30, at = NOW, seed = 42) => demoMentions(seed, frozenClock(at), { coin, days });

describe('invented mentions', () => {
  it('are the same on every run, differ by coin and seed, and ignore the case of the coin', () => {
    expect(read()).toEqual(read('btc'));
    expect(read('ETH')).not.toEqual(read());
    expect(read('BTC', 30, NOW, 7)).not.toEqual(read());
  });

  it('cover the days asked for, today last', () => {
    for (const days of [7, 30, 90]) {
      const rows = read('BTC', days);
      expect(rows).toHaveLength(days);
      expect(rows.at(-1)!.date).toBe(new Date(NOW / 1000).toISOString().slice(0, 10));
      expect(new Set(rows.map((r) => r.date)).size).toBe(days);
    }
  });

  it('keep a day as it was when the next one comes', () => {
    const before = read('SOL', 7);
    const after = read('SOL', 7, NOW + US_PER_DAY);
    expect(after.slice(0, 6)).toEqual(before.slice(1));
  });

  it('stay in range for any coin', () => {
    for (const coin of ['BTC', 'ETH', 'SOL', 'DOGE', '1000PEPE', 'X']) {
      for (const d of read(coin, 90)) {
        expect(Number.isInteger(d.mentions) && d.mentions >= 0).toBe(true);
        if (d.index !== null) expect(d.index >= 0 && d.index <= 100).toBe(true);
      }
    }
  });
});
