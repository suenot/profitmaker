import { beforeEach, describe, expect, it } from 'vitest';
import { defaultTradesFilters, useTradesWidgetsStore } from './tradesWidgetStore';

describe('tradesWidgetStore view settings (#78)', () => {
  beforeEach(() => useTradesWidgetsStore.setState({ widgets: {} }));

  it('gives a new widget the default filters, sort and auto-scroll', () => {
    const w = useTradesWidgetsStore.getState().getWidget('w1');
    expect(w.filters).toEqual(defaultTradesFilters);
    expect(w.sortBy).toBe('timestamp');
    expect(w.sortOrder).toBe('desc');
    expect(w.autoScroll).toBe(true);
  });

  it('fills fields missing from an entry saved before they existed', () => {
    useTradesWidgetsStore.setState({ widgets: { old: { tradesLimit: 100 } as any } });
    const w = useTradesWidgetsStore.getState().getWidget('old');
    expect(w.tradesLimit).toBe(100);
    expect(w.filters).toEqual(defaultTradesFilters);
    expect(w.sortOrder).toBe('desc');
  });

  it('keeps defaults when a partial update hits an old entry', () => {
    useTradesWidgetsStore.setState({ widgets: { old: { tradesLimit: 100 } as any } });
    useTradesWidgetsStore.getState().updateWidget('old', { sortBy: 'price' });
    const saved = useTradesWidgetsStore.getState().widgets.old;
    expect(saved.sortBy).toBe('price');
    expect(saved.tradesLimit).toBe(100);
    expect(saved.filters).toEqual(defaultTradesFilters);
  });

  it('returns the same filters object between reads, so memos stay put', () => {
    useTradesWidgetsStore.getState().updateWidget('w1', { filters: { ...defaultTradesFilters, side: 'buy' } });
    const { getWidget } = useTradesWidgetsStore.getState();
    expect(getWidget('w1').filters).toBe(getWidget('w1').filters);
  });
});
