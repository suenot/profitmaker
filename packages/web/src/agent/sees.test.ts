import { describe, expect, it } from 'vitest';
import type { Focus } from '../sync/bus';
import { seesLine, spanText } from './sees';

const us = (iso: string) => Date.parse(iso) * 1000;
const now = us('2026-12-22T12:00:00Z');
const focus = (over: Partial<Focus>): Focus =>
  ({
    dashboard: { id: 'd', title: 'Majors' },
    widget: { id: 'w', type: 'chart', title: 'Chart' },
    group: { id: 'g', name: 'Blue', color: '#00f', account: null, exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' },
    chart: null,
    ...over,
  }) as Focus;

describe('what the agent sees', () => {
  it('names the widget, its market and the visible candles', () => {
    const chart = { timeframe: '1h', range: { from_ts_us: us('2026-12-10T00:00:00Z'), to_ts_us: us('2026-12-18T00:00:00Z') } } as Focus['chart'];
    expect(seesLine(focus({ chart }), 'utc', now)).toBe('Chart, BTC/USDT on Binance spot, 1h, Dec 10 to Dec 18');
    expect(seesLine(focus({ chart: { ...chart!, range: null } }), 'utc', now)).toBe('Chart, BTC/USDT on Binance spot, 1h');
    expect(seesLine(focus({ widget: { id: 'n', type: 'notes', title: 'Notes' }, group: null }), 'utc', now)).toBe('Notes');
    expect(seesLine(focus({ widget: null, group: null }), 'utc', now)).toBe('Majors, no open widgets');
  });

  it('shows hours for a short span, in the time zone of the page, and the year when it is another one', () => {
    expect(spanText(us('2026-12-18T09:00:00Z'), us('2026-12-18T17:30:00Z'), 'utc', now)).toBe('Dec 18 09:00 to 17:30');
    expect(spanText(us('2026-12-18T09:00:00Z'), us('2026-12-18T17:30:00Z'), 'utc+7', now)).toBe('Dec 18 16:00 to Dec 19 00:30');
    expect(spanText(us('2025-12-18T00:00:00Z'), us('2026-02-01T00:00:00Z'), 'utc', now)).toBe('Dec 18, 2025 to Feb 1');
  });
});
