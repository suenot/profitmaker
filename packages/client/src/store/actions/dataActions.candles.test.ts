import { describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type { DataProviderStore } from '../types';
import { createDataActions } from './dataActions';

// updateCandles merges outside the immer draft and emits one chart event per
// update that changes the live edge (#86).

const c = (timestamp: number, close = timestamp) => ({ timestamp, open: close, high: close, low: close, close, volume: 1 });

function makeStore() {
  const emitChartUpdateEvent = vi.fn();
  const store = create<DataProviderStore>()(immer((set, get, api) => ({
    marketData: { candles: {} },
    activeSubscriptions: {},
    ...(createDataActions as any)(set, get, api),
    emitChartUpdateEvent,
  }) as unknown as DataProviderStore));
  const series = () => store.getState().marketData.candles.binance?.spot?.['BTC/USDT']?.['1m'];
  return { store, emitChartUpdateEvent, series };
}

describe('updateCandles (#86)', () => {
  it('stores the snapshot, then updates the open candle and appends', () => {
    const { store, emitChartUpdateEvent, series } = makeStore();
    store.getState().updateCandles('binance', 'BTC/USDT', [c(1), c(2), c(3)], '1m', 'spot');
    expect(emitChartUpdateEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'initial_load' }));

    store.getState().updateCandles('binance', 'BTC/USDT', [c(3, 30)], '1m', 'spot');
    expect(series()?.map((candle) => candle.close)).toEqual([1, 2, 30]);
    expect(emitChartUpdateEvent).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'update_last_candle',
      data: { lastCandle: c(3, 30), totalCandles: 3 },
    }));

    store.getState().updateCandles('binance', 'BTC/USDT', [c(3, 31), c(4)], '1m', 'spot');
    expect(series()?.map((candle) => candle.timestamp)).toEqual([1, 2, 3, 4]);
    expect(emitChartUpdateEvent).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'new_candles',
      data: expect.objectContaining({ newCandles: [c(4)], lastCandle: c(3, 31) }),
    }));
  });

  it('keeps the stored series and emits nothing on an empty update', () => {
    const { store, emitChartUpdateEvent, series } = makeStore();
    store.getState().updateCandles('binance', 'BTC/USDT', [c(1)], '1m', 'spot');
    const before = series();
    emitChartUpdateEvent.mockClear();
    store.getState().updateCandles('binance', 'BTC/USDT', [], '1m', 'spot');
    expect(series()).toBe(before);
    expect(emitChartUpdateEvent).not.toHaveBeenCalled();
  });
});
