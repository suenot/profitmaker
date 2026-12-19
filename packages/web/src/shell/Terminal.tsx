import { For, Show, createSignal } from 'solid-js';
import type { Widget } from '@profitmaker/types/contract';
import type { TzValue } from '../lib/tz';
import type { Groups } from '../state/groups';
import type { Prefs } from '../state/prefs';
import type { Workspace } from '../state/workspace';
import type { Bus } from '../sync/bus';
import { widgetInfo } from '../widgets/catalog';
import { Icon } from '../ui/Icon';
import type { Health } from './health';
import { ConnectionIndicator, SecondsAgo, StatusClock, TimezoneToggle } from './status';
import { WidgetMenu } from './WidgetMenu';

/**
 * The work area: the widgets of the active dashboard, the add menu on right
 * click, and the status bar (clock, connection, time zone). Until the window
 * manager lands (Phase 3) a widget is a frame at its saved place, and
 * collapsed widgets are not drawn.
 */
export function Terminal(props: {
  workspace: Workspace;
  groups: Groups;
  bus: Bus;
  prefs: Prefs;
  health: () => Health;
  offWidgets: () => readonly string[];
  header: import('@solidjs/web').JSX.Element;
}) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const visible = () => (props.workspace.active()?.widgets ?? []).filter((w) => w.is_visible && !w.is_minimized);
  const conn = () => {
    const s = props.health().status;
    return s === 'checking' ? 'warning' : s;
  };

  return (
    <div
      class="flex h-full min-h-screen flex-col bg-terminal-bg text-terminal-text"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuAt({ x: e.clientX, y: e.clientY });
      }}
    >
      {props.header}
      <main data-pm-workspace="" class="relative flex-1 p-0" style={{ height: 'calc(100vh - 86px)' }}>
        <For each={visible()}>{(w) => <WidgetFrame widget={w} groups={props.groups} onFocus={() => props.bus.widgets.bringToFront(w.id)} onRemove={() => void props.bus.widgets.remove(w.id)} />}</For>
      </main>
      <Show when={menuAt()}>
        {(at) => <WidgetMenu x={at().x} y={at().y} onClose={() => setMenuAt(null)} workspace={props.workspace} groups={props.groups} bus={props.bus} off={props.offWidgets} />}
      </Show>
      <div class="fixed bottom-2 right-2 flex items-center gap-2">
        <div class="flex items-center rounded-ui bg-terminal-accent/30 px-3 py-1 text-xs text-terminal-muted">
          <StatusClock tz={props.prefs.state.tz} />
        </div>
        <ConnectionIndicator
          status={conn()}
          onlineLabel="Backend connected"
          warningLabel="Checking connection…"
          offlineLabel="Backend offline"
          details={
            <Show when={props.health().checkedAt}>
              {(at) => (
                <div class="space-y-0.5">
                  <Show when={props.health().latencyMs !== null}>
                    <div>
                      <span class="text-gray-400">Ping: </span>
                      <span style={{ color: '#22c55e' }}>{props.health().latencyMs} ms</span>
                    </div>
                  </Show>
                  <div>
                    <span class="text-gray-400">Updated: </span>
                    <span class="text-gray-300">
                      <SecondsAgo since={at()} />
                    </span>
                  </div>
                </div>
              )}
            </Show>
          }
        />
        <TimezoneToggle value={props.prefs.state.tz} onChange={(tz: TzValue) => props.prefs.set('tz', tz)} expandOnHover />
      </div>
    </div>
  );
}

/** A widget's frame until Phase 3 ports the window manager and Phase 4 the widgets. */
function WidgetFrame(props: { widget: Widget; groups: Groups; onFocus: () => void; onRemove: () => void }) {
  const info = () => widgetInfo(props.widget.type);
  const group = () => props.groups.get(props.widget.group_id);
  return (
    <section
      class="pm-window"
      data-widget-id={props.widget.id}
      data-widget-type={props.widget.type}
      style={{
        left: `${props.widget.position.x}px`,
        top: `${props.widget.position.y}px`,
        width: `${props.widget.position.width}px`,
        height: `${props.widget.position.height}px`,
        'z-index': props.widget.position.z_index ?? 1,
      }}
      onMouseDown={() => props.onFocus()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <header class="pm-window-header flex items-center gap-2 px-3 text-sm">
        <Show when={group() && group()!.color !== 'transparent'}>
          <span class="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: group()!.color }} />
        </Show>
        <Show when={info()}>{(i) => <Icon icon={i().icon} size={14} class="shrink-0 text-terminal-muted" />}</Show>
        <h2 class="truncate font-medium">{props.widget.user_title ?? props.widget.default_title}</h2>
        <button type="button" class="ml-auto rounded-ui px-1.5 text-terminal-muted hover:text-terminal-negative" aria-label="Remove widget" onClick={() => props.onRemove()}>
          ×
        </button>
      </header>
      <div class="pm-window-body flex items-center justify-center text-xs text-terminal-muted">
        <span>{info()?.title ?? props.widget.type}</span>
      </div>
    </section>
  );
}
