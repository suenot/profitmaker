import { onCleanup } from 'solid-js';
import { Toaster, toast } from 'solid-sonner';
import type { NotificationType, Notifications } from '../state/notifications';

const DURATION: Record<NotificationType, number> = { success: 4000, error: 6000, warning: 5000, info: 4000 };

/** Every new notification also shows as a toast; a persistent one stays until closed. */
export function NotificationToasts(props: { notifications: Notifications; theme: 'light' | 'dark' }) {
  const off = props.notifications.onAdd((n) => {
    toast[n.type](n.title, { id: n.id, description: n.message, duration: n.persistent ? Number.POSITIVE_INFINITY : DURATION[n.type] });
  });
  onCleanup(off);
  onCleanup(props.notifications.onRemove((id) => void toast.dismiss(id)));
  // Next to the agent column when it is open, not over it.
  return <Toaster position="bottom-right" theme={props.theme} richColors closeButton offset={{ right: 'calc(var(--pm-dock, 0px) + 24px)', bottom: 24 }} />;
}
