/**
 * Subscriber identity for deduplicated subscriptions (#71).
 *
 * A bare counter cannot tell a repeat subscribe by the same widget from a new
 * widget, so a widget that re-ran its effect inflated the count and its stream
 * never stopped, and an unsubscribe from an id that never subscribed could drop
 * another widget's stream. Tracking ids makes both calls idempotent per id.
 */
/**
 * Subscriber id of a widget. The widget and its settings panel must use the same
 * id: the widget owns the subscription and its unmount cleanup removes it, so a
 * settings panel that subscribed under its own id leaked a stream every time the
 * drawer closed (#72). Built-in widgets are rendered without a dashboardId, so
 * they and their settings panels both fall back to 'default'.
 */
export function widgetSubscriberId(widgetId: string, dashboardId = 'default'): string {
  return `${dashboardId}-${widgetId}`;
}

interface SubscriberSet {
  subscriberCount: number;
  subscribers?: string[];
}

/** Adds the id. Returns false when the id already holds the subscription. */
export function addSubscriber(sub: SubscriberSet, subscriberId: string): boolean {
  if (!sub.subscribers) sub.subscribers = [];
  if (sub.subscribers.includes(subscriberId)) return false;
  sub.subscribers.push(subscriberId);
  sub.subscriberCount = sub.subscribers.length;
  return true;
}

/** Removes the id. Returns false when the id did not hold the subscription. */
export function removeSubscriber(sub: SubscriberSet, subscriberId: string): boolean {
  if (!sub.subscribers) {
    // Entry created without ids: fall back to the plain counter.
    sub.subscriberCount--;
    return true;
  }
  const index = sub.subscribers.indexOf(subscriberId);
  if (index === -1) return false;
  sub.subscribers.splice(index, 1);
  sub.subscriberCount = sub.subscribers.length;
  return true;
}
