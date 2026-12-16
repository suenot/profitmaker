// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { enabledIndicators, useChartIndicatorsStore } from './chartIndicatorsStore';

describe('chartIndicatorsStore', () => {
  beforeEach(() => {
    localStorage.clear();
    useChartIndicatorsStore.setState({ widgets: new Map() });
  });

  it('starts with every indicator off and returns a stable default', () => {
    const { getWidget } = useChartIndicatorsStore.getState();
    expect(enabledIndicators(getWidget('w1').settings)).toEqual([]);
    expect(getWidget('w1')).toBe(getWidget('w1'));
  });

  it('toggles per widget and lists them in catalog order', () => {
    const { setIndicator } = useChartIndicatorsStore.getState();
    setIndicator('w1', 'macd', true);
    setIndicator('w1', 'sma', true);
    setIndicator('w2', 'rsi', true);
    setIndicator('w1', 'macd', false);
    const { getWidget } = useChartIndicatorsStore.getState();
    expect(enabledIndicators(getWidget('w1').settings)).toEqual(['sma']);
    expect(enabledIndicators(getWidget('w2').settings)).toEqual(['rsi']);
  });

  it('restores saved toggles and drops bad values', async () => {
    localStorage.setItem('chart-indicators-store', JSON.stringify({
      version: 1,
      state: { widgets: [['w1', { widgetId: 'w1', settings: { ema: true, rsi: 'yes', bogus: true } }], ['', {}]] },
    }));
    await useChartIndicatorsStore.persist.rehydrate();
    const { widgets, getWidget } = useChartIndicatorsStore.getState();
    expect([...widgets.keys()]).toEqual(['w1']);
    expect(enabledIndicators(getWidget('w1').settings)).toEqual(['ema']);
  });
});
