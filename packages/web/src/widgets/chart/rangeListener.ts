/**
 * NightVision range-update subscription (#81).
 *
 * NightVision keeps one handler per `component:event` on an event bus owned
 * by the chart instance, and its `off` takes the component and the event
 * type as two arguments: `off('app:$range-update', handler)` removes nothing.
 * The listener is attached to one instance and detached from that same
 * instance when the chart goes away.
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
