/**
 * NightVision range-update subscription (#81).
 *
 * NightVision keeps one handler per `component:event` on an event bus owned
 * by the chart instance, and its `off` takes the component and the event
 * type as two arguments: `off('app:$range-update', handler)` removes nothing.
 * The chart widget recreates the instance on resize, so the listener has to
 * be attached to each new instance and detached from the one it was attached
 * to, not from whatever instance the ref holds at cleanup time.
 */
export const RANGE_UPDATE_COMPONENT = 'app';
export const RANGE_UPDATE_EVENT = '$range-update';

export type ChartRange = [number, number];

export interface NightVisionEventBus {
  on(componentAndType: string, handler: (payload: ChartRange) => void): void;
  off(component: string, type?: string | null): void;
}

/** Attaches `handler` to the chart's range updates; returns the detach call. */
export function onRangeUpdate(
  chart: { events?: NightVisionEventBus } | null | undefined,
  handler: (range: ChartRange) => void,
): () => void {
  const events = chart?.events;
  if (!events) return () => {};
  events.on(`${RANGE_UPDATE_COMPONENT}:${RANGE_UPDATE_EVENT}`, handler);
  return () => events.off(RANGE_UPDATE_COMPONENT, RANGE_UPDATE_EVENT);
}
