import { Errored, For, Loading, Show, createSignal, lazy } from 'solid-js';
import type { DataClient } from '../data/client';
import type { TzValue } from '../lib/tz';
import type { Portfolio } from '../portfolio/service';
import type { Deals } from '../state/deals';
import type { SystemEnv } from '../widgets/env';
import type { Groups } from '../state/groups';
import type { Hotkeys } from '../state/hotkeys';
import type { Notifications } from '../state/notifications';
import type { Prefs } from '../state/prefs';
import type { Workspace } from '../state/workspace';
import type { Bus } from '../sync/bus';
import { widgetInfo } from '../widgets/catalog';
import { createWidgetEnv, type WidgetEnvDeps } from '../widgets/env';
import { createPicks } from '../state/picks';
import type { WidgetLook } from '../widgets/look';
import { widgetModule } from '../widgets/registry';
import { CollapsedZone } from '../windows/CollapsedZone';
import { GroupMenu } from '../windows/GroupMenu';
import { InstrumentPicker } from '../windows/InstrumentPicker';
import { PendingBody, UnknownWidget } from '../windows/placeholders';
import { WidgetFrame } from '../windows/WidgetFrame';
import type { Health } from './health';
import { ConnectionIndicator, SecondsAgo, StatusClock, TimezoneToggle } from './status';
import { WidgetMenu } from './WidgetMenu';

// The drawer carries the dialog library (Kobalte): it loads on the first open.
const SettingsDrawer = lazy(() => import('../widgets/SettingsDrawer'), { export: 'SettingsDrawer' });

/**
 * The work area: the widgets of the active dashboard in their window frames,
 * the strip of collapsed widgets, the add menu on right click (on the work
 * area and on a widget alike), and the status bar (clock, connection, time
 * zone). A ported widget draws its body (loaded on first use) and has its
 * settings in the drawer; the rest are placeholders until Phase 4 ports them.
 */
export function Terminal(props: {
  workspace: Workspace;
  groups: Groups;
  bus: Bus;
  prefs: Prefs;
  health: () => Health;
  offWidgets: () => readonly string[];
  header: import('@solidjs/web').JSX.Element;
  data: DataClient;
  /** The look the active theme gives books and tapes. */
  look: () => WidgetLook;
  hotkeys: Hotkeys;
  notifications: Notifications;
  portfolio: Portfolio;
  deals: Deals;
  system: SystemEnv;
}) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  /** The group menu or instrument picker open next to a widget header. */
  const [popover, setPopover] = createSignal<{ kind: 'group' | 'instrument'; widgetId: string; anchor: DOMRect } | null>(null);
  const popoverWidget = (kind: 'group' | 'instrument') => {
    const p = popover();
    return p && p.kind === kind ? props.workspace.widget(p.widgetId) : undefined;
  };
  /** The widget whose settings drawer is open; kept while it slides out. */
  const [settingsId, setSettingsId] = createSignal<string | null>(null);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [settingsUsed, setSettingsUsed] = createSignal(false);
  const settingsWidget = () => {
    const id = settingsId();
    return id ? props.workspace.widget(id) : undefined;
  };
  const picks = createPicks();
  const deps: WidgetEnvDeps = {
    groups: props.groups,
    data: props.data,
    bus: props.bus,
    prefs: props.prefs,
    look: () => props.look(),
    hotkeys: props.hotkeys,
    notify: (n) => void props.notifications.add(n),
    portfolio: props.portfolio,
    deals: props.deals,
    picks,
    system: props.system,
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
      class="flex h-full min-h-screen flex-col bg-terminal-bg pr-[var(--pm-dock,0px)] text-terminal-text"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuAt({ x: e.clientX, y: e.clientY });
      }}
    >
      {props.header}
      <main ref={(el) => (main = el)} data-pm-workspace="" class="relative flex-1 p-0" style={{ height: 'calc(100vh - 86px)' }}>
        <For each={visible()}>
          {(w) => {
            // Reactive: a module widget gets its body once its module has loaded.
            const mod = () => widgetModule(w.type);
            const env = createWidgetEnv(() => w, deps);
            const Actions = widgetModule(w.type)?.HeaderActions;
            return (
              <WidgetFrame
                widget={w}
                siblings={all}
                groups={props.groups}
                bus={props.bus}
                area={() => main}
                onSettings={(widget) => {
                  setSettingsId(widget.id);
                  setSettingsUsed(true);
                  setSettingsOpen(true);
                }}
                onGroupMenu={(widget, anchor) => setPopover({ kind: 'group', widgetId: widget.id, anchor })}
                onInstrumentMenu={(widget, anchor) => setPopover({ kind: 'instrument', widgetId: widget.id, anchor })}
                pending={!mod() && widgetInfo(w.type) !== undefined}
                headerActions={Actions ? <Actions {...env} /> : undefined}
              >
                <Show
                  when={mod()}
                  fallback={
                    <Show when={widgetInfo(w.type)} fallback={<UnknownWidget type={w.type} onRemove={() => void props.bus.widgets.remove(w.id)} />}>
                      {(info) => <PendingBody info={info()} />}
                    </Show>
                  }
                >
                  {(m) => {
                    const Body = m().Body;
                    return (
                      <Loading fallback={<div class="h-full" />}>
                        <Body {...env} />
                      </Loading>
                    );
                  }}
                </Show>
              </WidgetFrame>
            );
          }}
        </For>
      </main>
      <CollapsedZone widgets={all} bus={props.bus} />
      <Show when={settingsUsed()}>
        {/* A drawer chunk that fails to load must not stop the terminal: the error shows with a retry. */}
        <Errored
          fallback={(err, reset) => (
            <Show when={settingsOpen()}>
              <LoadFailed what="The settings" error={err()} onRetry={reset} onClose={() => setSettingsOpen(false)} />
            </Show>
          )}
        >
          <Loading>
            <SettingsDrawer open={settingsOpen() && settingsWidget() !== undefined} widget={settingsWidget()} deps={deps} onClose={() => setSettingsOpen(false)} />
          </Loading>
        </Errored>
      </Show>
      <Show when={popoverWidget('group')}>
        {(w) => <GroupMenu widget={w()} anchor={popover()!.anchor} groups={props.groups} accounts={props.bus.accounts} bus={props.bus} onClose={() => setPopover(null)} />}
      </Show>
      <Show when={popoverWidget('instrument')}>
        {(w) => <InstrumentPicker widget={w()} group={props.groups.of(w())} anchor={popover()!.anchor} accounts={props.bus.accounts} bus={props.bus} onClose={() => setPopover(null)} />}
      </Show>
      <Show when={menuAt()}>
        {(at) => <WidgetMenu x={at().x} y={at().y} onClose={() => setMenuAt(null)} workspace={props.workspace} groups={props.groups} bus={props.bus} off={props.offWidgets} features={() => props.system.runtime()?.features} />}
      </Show>
      <div class="fixed right-[calc(0.5rem+var(--pm-dock,0px))] bottom-2 flex items-center gap-2">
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
        <TimezoneToggle
          value={props.prefs.state.tz}
          onChange={(tz: TzValue) => props.prefs.set('tz', tz)}
          unit={props.prefs.state.time_unit}
          onUnit={(unit) => props.prefs.set('time_unit', unit)}
          expandOnHover
        />
      </div>
    </div>
  );
}

/** A part of the page whose code failed to load (a dropped connection, a new release): retry or close. */
export function LoadFailed(props: { what: string; error: unknown; onRetry: () => void; onClose: () => void }) {
  return (
    <div class="fixed top-4 right-4 z-[10003] w-80 rounded-ui border border-terminal-border bg-terminal-widget p-4 text-sm shadow-lg" role="alert">
      <div class="font-medium text-terminal-text">{props.what} could not load</div>
      <div class="mt-1 text-xs break-words text-terminal-muted">{props.error instanceof Error ? props.error.message : String(props.error)}</div>
      <div class="mt-3 flex gap-2">
        <button type="button" class="rounded-ui bg-brand px-3 py-1 text-xs text-brand-ink" onClick={() => props.onRetry()}>
          Retry
        </button>
        <button type="button" class="rounded-ui border border-terminal-border px-3 py-1 text-xs text-terminal-text" onClick={() => props.onClose()}>
          Close
        </button>
      </div>
    </div>
  );
}
