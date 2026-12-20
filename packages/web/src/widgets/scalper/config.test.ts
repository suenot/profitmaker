import { describe, expect, it } from 'vitest';
import { MIN_PANE_WIDTH, SCALPER_DEFAULTS, defaultLayout, readLayout, readScalperConfig, reorderPanes, resizePanes, visiblePanes } from './config';

describe('Scalper config', () => {
  it('reads valid values and falls back field by field', () => {
    expect(readScalperConfig(undefined)).toEqual(SCALPER_DEFAULTS);
    const c = readScalperConfig({ quantity: 0.5, stepMultiplier: 5, rowHeight: 24, clusterSeconds: 15, ticksPerCandle: 50, volumeFilter: 2, showHeader: false, bottom: { pnl: false } });
    expect(c).toMatchObject({ quantity: 0.5, stepMultiplier: 5, rowHeight: 24, clusterSeconds: 15, ticksPerCandle: 50, volumeFilter: 2, showHeader: false, showBottomBar: true, bottom: { position: true, pnl: false } });
    const bad = readScalperConfig({ quantity: -1, stepMultiplier: 3, rowHeight: 50, clusterSeconds: 7, ticksPerCandle: 30, volumeFilter: -1, showHeader: 'no' });
    expect(bad).toEqual(SCALPER_DEFAULTS);
  });

  it('keeps a saved layout, drops unknown panes and appends missing ones', () => {
    const l = readLayout({ order: ['book', 'nope', 'cluster', 'book'], visible: { tape: true, book: 'x' }, widths: { book: 50, tick: 1 } });
    expect(l.order).toEqual(['book', 'cluster', 'tick', 'bubble', 'tape']);
    expect(l.visible).toMatchObject({ tape: true, book: true });
    expect(l.widths).toMatchObject({ book: 50, tick: defaultLayout().widths.tick });
    expect(visiblePanes(l)).toEqual(['book', 'cluster', 'bubble', 'tape']);
  });

  it('moves a pane to where another sits and resizes neighbors without going under the minimum', () => {
    expect(reorderPanes(['cluster', 'tick', 'bubble', 'book', 'tape'], 'book', 'cluster')).toEqual(['book', 'cluster', 'tick', 'bubble', 'tape']);
    const w = defaultLayout().widths;
    expect(resizePanes(w, 'bubble', 'book', 10)).toMatchObject({ bubble: 25, book: 20 });
    expect(resizePanes(w, 'bubble', 'book', -100)).toMatchObject({ bubble: MIN_PANE_WIDTH, book: 40 });
  });
});
