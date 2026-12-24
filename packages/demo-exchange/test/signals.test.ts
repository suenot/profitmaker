import { describe, expect, it } from 'bun:test';
import { US_PER_DAY, frozenClock } from '../src/clock';
import { demoSignals } from '../src/signals';
import { NOW } from './helpers';

const read = (q: { symbol?: string; days?: number } = {}, at = NOW, seed = 42) => demoSignals(seed, frozenClock(at), { days: 180, ...q });
const us = (iso: string) => Date.parse(iso) * 1000;

describe('invented signals', () => {
  it('are the same on every run and differ by seed', () => {
    expect(read()).toEqual(read());
    expect(read({}, NOW, 7)).not.toEqual(read());
  });

  it('read closed weekdays only', () => {
    // Friday, December 18, 2026.
    expect(read({}, us('2026-12-18T20:59:59Z'))[0]!.session).toBe('2026-12-17');
    expect(read({}, us('2026-12-18T21:00:00Z'))[0]!.session).toBe('2026-12-18');
    expect(read({}, us('2026-12-20T12:00:00Z'))[0]!.session).toBe('2026-12-18');
    expect(read({}, us('2026-12-21T12:00:00Z'))[0]!.session).toBe('2026-12-18');
    for (const e of read().flatMap((s) => s.events)) {
      expect([0, 6]).not.toContain(new Date(e.session).getUTCDay());
      expect(e.closedUs).toBe(us(`${e.session}T21:00:00Z`));
      expect(e.closedUs).toBeLessThanOrEqual(NOW);
      expect(e.detail).not.toMatch(/[{}]/);
    }
  });

  it('give events oldest first, within the days asked', () => {
    const long = read({ days: 400 });
    const short = read({ days: 30 });
    long.forEach((s, i) => {
      expect(s.events.map((e) => e.session)).toEqual(s.events.map((e) => e.session).sort());
      expect(short[i]!.events).toEqual(s.events.filter((e) => e.closedUs >= NOW - 30 * US_PER_DAY));
    });
    expect(long.flatMap((s) => s.events).length).toBeGreaterThan(50);
  });

  it('say since when the state holds, and keep the past as time moves on', () => {
    for (const s of read()) {
      if (s.state === null) continue;
      expect(s.since! <= s.session!).toBe(true);
      if (s.state === 'confirmed' || s.state === 'invalidated') expect(s.events.at(-1)).toMatchObject({ session: s.since!, state: s.state });
    }
    const later = read({ days: 400 }, NOW + 20 * US_PER_DAY);
    read().forEach((s, i) => {
      const seen = new Set(later[i]!.events.map((e) => `${e.session} ${e.state} ${e.detail}`));
      for (const e of s.events) expect(seen.has(`${e.session} ${e.state} ${e.detail}`)).toBe(true);
    });
  });

  it('carry a result of a test, and none passes: the tickers are real', () => {
    const tests = read().map((s) => s.test);
    expect([...new Set(tests.map((t) => t.verdict))].sort()).toEqual(['not_passed', 'not_tested', 'too_few_trades']);
    for (const t of tests) {
      const ran = t.verdict !== 'not_tested';
      expect([t.trades > 0, t.netBp !== null, t.chanceBp !== null]).toEqual([ran, ran, ran]);
    }
  });

  it('are read by ticker in any case; a rule with no bars says why', () => {
    expect(read({ symbol: 'aapl' }).map((s) => s.symbol)).toEqual(['AAPL', 'AAPL']);
    expect(read({ symbol: 'BTC' })).toEqual([]);
    const [nvda] = read({ symbol: 'NVDA' });
    expect(nvda).toMatchObject({ state: null, session: null, events: [] });
    expect(nvda!.reasons).toHaveLength(1);
  });
});
