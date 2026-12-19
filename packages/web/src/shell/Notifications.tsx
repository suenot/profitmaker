import { onCleanup } from 'solid-js';
import { Toaster, toast } from 'solid-sonner';
import type { NotificationType, Notifications } from '../state/notifications';

const DURATION: Record<NotificationType, number> = { success: 4000, error: 6000, warning: 5000, info: 4000 };

/** Every new notification also shows as a toast; a persistent one stays until closed. */
export function NotificationToasts(props: { notifications: Notifications; theme: 'light' | 'dark' }) {
  const off = props.notifications.onAdd((n) => {
    toast[n.type](n.title, { description: n.message, duration: n.persistent ? Number.POSITIVE_INFINITY : DURATION[n.type] });
  });
  onCleanup(off);
  return <Toaster position="bottom-right" theme={props.theme} richColors closeButton />;
}
