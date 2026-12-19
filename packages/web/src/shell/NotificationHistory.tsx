import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { Bell, CheckCheck, CircleAlert, CircleCheck, CircleX, Info, Trash2, X } from 'lucide';
import { formatClock, tzOffsetHours } from '../lib/time';
import type { Notification, NotificationType, Notifications } from '../state/notifications';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';

const ICONS = { success: CircleCheck, error: CircleX, warning: CircleAlert, info: Info } as const;
const COLORS: Record<NotificationType, string> = {
  success: 'text-green-600 dark:text-green-400',
  error: 'text-red-600 dark:text-red-400',
  warning: 'text-orange-600 dark:text-orange-400',
  info: 'text-blue-600 dark:text-blue-400',
};
const BADGES: Record<NotificationType, string> = {
  success: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
  error: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
  warning: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200',
  info: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
};

/** The calendar date of an instant in the chosen zone, as a Date whose UTC fields hold it. */
function inZone(ms: number, tz: string): Date {
  return new Date(ms + tzOffsetHours(tz, new Date(ms)) * 3_600_000);
}
const dateKey = (d: Date) => `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;

/** The day heading of a notification, in the zone the clocks use. */
export function dayOf(tsUs: number, tz: string, nowMs: number): string {
  const date = inZone(Math.floor(tsUs / 1000), tz);
  const today = inZone(nowMs, tz);
  if (dateKey(date) === dateKey(today)) return 'Today';
  // The calendar day before, not 24 hours before (a DST day is 23 or 25 hours).
  const yesterday = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1));
  if (dateKey(date) === dateKey(yesterday)) return 'Yesterday';
  return date.toLocaleDateString('en-US', { day: '2-digit', month: 'long', timeZone: 'UTC' });
}

function Item(props: { n: Notification; tz: string; onRead: () => void; onRemove: () => void }) {
  return (
    <div class={`border-l-4 p-4 ${props.n.read ? 'border-l-terminal-border bg-terminal-accent/30' : 'border-l-brand bg-terminal-widget'}`} data-testid="notification-item">
      <div class="flex items-start gap-3">
        <span class={`mt-0.5 shrink-0 ${COLORS[props.n.type]}`}>
          <Icon icon={ICONS[props.n.type]} size={20} />
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex items-start justify-between gap-2">
            <div class="flex-1">
              <div class="mb-1 flex items-center gap-2">
                <h4 class={`text-sm font-medium ${props.n.read ? 'text-terminal-muted' : 'text-terminal-text'}`}>{props.n.title}</h4>
                <span class={`rounded px-1.5 py-0.5 text-xs ${BADGES[props.n.type]}`}>{props.n.type}</span>
                <Show when={!props.n.read}>
                  <span class="h-2 w-2 shrink-0 rounded-full bg-brand" />
                </Show>
              </div>
              <Show when={props.n.message}>
                <p class="text-sm text-terminal-muted">{props.n.message}</p>
              </Show>
              <p class="mt-2 font-mono text-xs text-terminal-muted">{formatClock(props.n.ts_us, { tz: props.tz, precision: 's' })}</p>
            </div>
            <div class="flex items-center gap-1">
              <Show when={!props.n.read}>
                <button type="button" class="rounded-ui p-2 text-terminal-muted hover:bg-terminal-accent hover:text-terminal-text" title="Mark as read" onClick={() => props.onRead()}>
                  <Icon icon={CheckCheck} size={16} />
                </button>
              </Show>
              <button type="button" class="rounded-ui p-2 text-terminal-muted hover:bg-terminal-accent hover:text-terminal-negative" title="Delete notification" onClick={() => props.onRemove()}>
                <Icon icon={X} size={16} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function NotificationHistory(props: { open: boolean; onOpenChange: (v: boolean) => void; notifications: Notifications; tz: string }) {
  // "Today" moves on at midnight: the clock is read on open and every minute while open.
  const [now, setNow] = createSignal(Date.now());
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      setNow(Date.now());
      const id = setInterval(() => setNow(Date.now()), 60_000);
      return () => clearInterval(id);
    },
  );
  const groups = createMemo(() => {
    const out: Array<{ day: string; items: Notification[] }> = [];
    const at = now();
    for (const n of props.notifications.state.items) {
      const day = dayOf(n.ts_us, props.tz, at);
      const last = out[out.length - 1];
      if (last && last.day === day) last.items.push(n);
      else out.push({ day, items: [n] });
    }
    return out;
  });
  const unread = () => props.notifications.unreadCount();
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      width="28rem"
      testid="notification-history"
      title={
        <span class="flex items-center gap-2">
          <Icon icon={Bell} size={20} />
          Notifications
          <Show when={unread() > 0}>
            <span class="ml-2 rounded-full bg-red-600 px-2 text-xs text-white">{unread()}</span>
          </Show>
        </span>
      }
      description="History of all notifications"
    >
      <Show
        when={props.notifications.state.items.length > 0}
        fallback={
          <div class="flex h-full flex-col items-center justify-center p-8 text-center">
            <Icon icon={Bell} size={48} class="mb-4 text-terminal-muted" />
            <h3 class="mb-2 text-lg font-medium text-terminal-muted">No notifications</h3>
            <p class="text-sm text-terminal-muted">All notifications will appear here</p>
          </div>
        }
      >
        <div class="flex gap-2 border-b border-terminal-border bg-terminal-accent/20 p-4">
          <Show when={unread() > 0}>
            <button type="button" class="flex flex-1 items-center justify-center gap-2 rounded-ui border border-terminal-border px-3 py-1.5 text-sm hover:bg-terminal-accent" onClick={() => props.notifications.markAllRead()}>
              <Icon icon={CheckCheck} size={16} /> Mark all read
            </button>
          </Show>
          <button type="button" class="flex flex-1 items-center justify-center gap-2 rounded-ui border border-terminal-border px-3 py-1.5 text-sm hover:bg-terminal-accent" onClick={() => props.notifications.clear()}>
            <Icon icon={Trash2} size={16} /> Clear all
          </button>
        </div>
        <For each={groups()}>
          {(g) => (
            <div>
              <div class="sticky top-0 border-b border-terminal-border bg-terminal-widget/95 px-4 py-2 backdrop-blur-sm">
                <h3 class="text-sm font-medium text-terminal-muted">{g.day}</h3>
              </div>
              <For each={g.items}>
                {(n) => <Item n={n} tz={props.tz} onRead={() => props.notifications.markRead(n.id)} onRemove={() => props.notifications.remove(n.id)} />}
              </For>
            </div>
          )}
        </For>
      </Show>
    </Sheet>
  );
}

export default NotificationHistory;
