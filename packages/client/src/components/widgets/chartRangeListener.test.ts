import { describe, expect, it, vi } from 'vitest';
import { onRangeUpdate, type ChartRange, type NightVisionEventBus } from './chartRangeListener';

/** Same semantics as night-vision's Events class (one handler per component:type). */
class FakeEvents implements NightVisionEventBus {
  handlers: Record<string, Record<string, (payload: ChartRange) => void>> = {};
  on(componentAndType: string, handler: (payload: ChartRange) => void) {
    const [component, type] = componentAndType.split(':');
    (this.handlers[type] ??= {})[component] = handler;
  }
  off(component: string, type: string | null = null) {
    if (type && this.handlers[type]) {
      delete this.handlers[type][component];
      return;
    }
    for (const key in this.handlers) delete this.handlers[key][component];
  }
  emit(type: string, payload: ChartRange) {
    for (const handler of Object.values(this.handlers[type] ?? {})) handler(payload);
  }
}

describe('onRangeUpdate (#81)', () => {
  it('delivers range updates and really detaches', () => {
    const chart = { events: new FakeEvents() };
    const handler = vi.fn();
    const detach = onRangeUpdate(chart, handler);
    chart.events.emit('$range-update', [1, 2]);
    expect(handler).toHaveBeenCalledWith([1, 2]);
    detach();
    chart.events.emit('$range-update', [3, 4]);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('the old (component:type, handler) off call is a no-op on this bus', () => {
    const events = new FakeEvents();
    const handler = vi.fn();
    events.on('app:$range-update', handler);
    (events.off as (a: string, b: unknown) => void)('app:$range-update', handler);
    events.emit('$range-update', [1, 2]);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('detaches from the instance it attached to, after the chart is recreated', () => {
    const first = { events: new FakeEvents() };
    const second = { events: new FakeEvents() };
    const handler = vi.fn();
    const detachFirst = onRangeUpdate(first, handler);
    const detachSecond = onRangeUpdate(second, handler);
    detachFirst();
    second.events.emit('$range-update', [5, 6]);
    expect(handler).toHaveBeenCalledWith([5, 6]);
    detachSecond();
    second.events.emit('$range-update', [7, 8]);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('is a no-op without a chart', () => {
    expect(() => onRangeUpdate(null, vi.fn())()).not.toThrow();
  });
});
