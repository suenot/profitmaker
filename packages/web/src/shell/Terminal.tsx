import { For, Show, createSignal } from 'solid-js';
import type { Widget } from '@profitmaker/types/contract';
import type { TzValue } from '../lib/tz';
import type { Groups } from '../state/groups';
import type { Prefs } from '../state/prefs';
import type { Workspace } from '../state/workspace';
import type { Bus } from '../sync/bus';
import { widgetInfo } from '../widgets/catalog';
import { CollapsedZone } from '../windows/CollapsedZone';
import { GroupMenu } from '../windows/GroupMenu';
import { InstrumentPicker } from '../windows/InstrumentPicker';
import { PendingBody, UnknownWidget } from '../windows/placeholders';
import { WidgetFrame } from '../windows/WidgetFrame';
import type { Health } from './health';
import { ConnectionIndicator, SecondsAgo, StatusClock, TimezoneToggle } from './status';
import { WidgetMenu } from './WidgetMenu';

/**
 * The work area: the widgets of the active dashboard in their window frames,
 * the strip of collapsed widgets, the add menu on right click (on the work
 * area and on a widget alike), and the status bar (clock, connection, time
 * zone). Widget bodies come with the widgets (Phase 4).
 */
export function Terminal(props: {
  workspace: Workspace;
  groups: Groups;
  bus: Bus;
  prefs: Prefs;
  health: () => Health;
  offWidgets: () => readonly string[];
  header: import('@solidjs/web').JSX.Element;
  /** A widget's settings button (the settings drawer comes with the widgets, Phase 4). */
  onWidgetSettings?: (widget: Widget) => void;
}) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  /** The group menu or instrument picker open next to a widget header. */
  const [popover, setPopover] = createSignal<{ kind: 'group' | 'instrument'; widgetId: string; anchor: DOMRect } | null>(null);
  const popoverWidget = (kind: 'group' | 'instrument') => {
    const p = popover();
    return p && p.kind === kind ? props.workspace.widget(p.widgetId) : undefined;
  };
  let main: HTMLElement | undefined;
  const all = () => props.workspace.active()?.widgets ?? [];
  const visible = () => all().filter((w) => w.is_visible);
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
      <main ref={(el) => (main = el)} data-pm-workspace="" class="relative flex-1 p-0" style={{ height: 'calc(100vh - 86px)' }}>
        <For each={visible()}>
          {(w) => (
            <WidgetFrame
              widget={w}
              siblings={all}
              groups={props.groups}
              bus={props.bus}
              area={() => main}
              onSettings={props.onWidgetSettings}
              onGroupMenu={(widget, anchor) => setPopover({ kind: 'group', widgetId: widget.id, anchor })}
              onInstrumentMenu={(widget, anchor) => setPopover({ kind: 'instrument', widgetId: widget.id, anchor })}
              pending={widgetInfo(w.type) !== undefined}
            >
              <Show when={widgetInfo(w.type)} fallback={<UnknownWidget type={w.type} onRemove={() => void props.bus.widgets.remove(w.id)} />}>
                {(info) => <PendingBody info={info()} />}
              </Show>
            </WidgetFrame>
          )}
        </For>
      </main>
      <CollapsedZone widgets={all} bus={props.bus} />
      <Show when={popoverWidget('group')}>
        {(w) => <GroupMenu widget={w()} anchor={popover()!.anchor} groups={props.groups} accounts={props.bus.accounts} bus={props.bus} onClose={() => setPopover(null)} />}
      </Show>
      <Show when={popoverWidget('instrument')}>
        {(w) => <InstrumentPicker widget={w()} group={props.groups.get(w().group_id)} anchor={popover()!.anchor} accounts={props.bus.accounts} bus={props.bus} onClose={() => setPopover(null)} />}
      </Show>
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
