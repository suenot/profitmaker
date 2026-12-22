import type { DocHost } from '../persist/host';
import { randomId } from '../lib/ids';
import { nowUs } from '../lib/time';
import { isRow } from './sanitize';

export type NotificationType = 'success' | 'error' | 'warning' | 'info';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  message?: string;
  ts_us: number;
  read: boolean;
  /** Stays on screen until dismissed. */
  persistent?: boolean;
}

/** The notification history, newest first, at most MAX_NOTIFICATIONS. */
export interface NotificationsDoc {
  items: Notification[];
}

export const NOTIFICATIONS_VERSION = 1;
export const MAX_NOTIFICATIONS = 100;
const TYPES: readonly NotificationType[] = ['success', 'error', 'warning', 'info'];

export function sanitizeNotification(v: unknown): Notification | undefined {
  if (!isRow(v) || typeof v.id !== 'string' || typeof v.title !== 'string') return undefined;
  const ts = v.ts_us;
  return {
    id: v.id,
    type: TYPES.includes(v.type as NotificationType) ? (v.type as NotificationType) : 'info',
    title: v.title,
    ...(typeof v.message === 'string' ? { message: v.message } : {}),
    ts_us: typeof ts === 'number' && Number.isFinite(ts) && ts >= 0 ? Math.trunc(ts) : 0,
    read: v.read === true,
    ...(v.persistent === true ? { persistent: true } : {}),
  };
}

export function loadNotifications(data: unknown, version: number): NotificationsDoc | undefined {
  if (version !== NOTIFICATIONS_VERSION || !isRow(data) || !Array.isArray(data.items)) return undefined;
  return { items: data.items.flatMap((n) => sanitizeNotification(n) ?? []).slice(0, MAX_NOTIFICATIONS) };
}

export type Notifications = ReturnType<typeof createNotifications>;

export function createNotifications(host: DocHost) {
  const doc = host.define<NotificationsDoc>({
    name: 'notifications',
    version: NOTIFICATIONS_VERSION,
    initial: () => ({ items: [] }),
    load: loadNotifications,
  });
  const listeners = new Set<(n: Notification) => void>();
  const removeListeners = new Set<(id: string) => void>();
  return {
    doc,
    state: doc.state,
    unreadCount: () => doc.state.items.reduce((n, item) => n + (item.read ? 0 : 1), 0),
    /** Adds to the history and tells the listeners (the toasts). */
    add(input: { type: NotificationType; title: string; message?: string; persistent?: boolean }): Notification {
      const n: Notification = {
        id: randomId('n-'),
        type: input.type,
        title: input.title,
        ...(input.message ? { message: input.message } : {}),
        ts_us: nowUs(),
        read: false,
        ...(input.persistent ? { persistent: true } : {}),
      };
      doc.update((d) => {
        d.items.unshift(n);
        if (d.items.length > MAX_NOTIFICATIONS) d.items.length = MAX_NOTIFICATIONS;
      });
      for (const fn of listeners) fn(n);
      return n;
    },
    markRead(id: string) {
      doc.update((d) => {
        const n = d.items.find((x) => x.id === id);
        if (n) n.read = true;
      });
    },
    markAllRead() {
      doc.update((d) => {
        for (const n of d.items) n.read = true;
      });
    },
    remove(id: string) {
      doc.update((d) => {
        const i = d.items.findIndex((x) => x.id === id);
        if (i !== -1) d.items.splice(i, 1);
      });
      for (const fn of removeListeners) fn(id);
    },
    clear() {
      doc.update((d) => {
        d.items.length = 0;
      });
    },
    onAdd(fn: (n: Notification) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** One notification was removed: its toast goes too. */
    onRemove(fn: (id: string) => void): () => void {
      removeListeners.add(fn);
      return () => removeListeners.delete(fn);
    },
  };
}
