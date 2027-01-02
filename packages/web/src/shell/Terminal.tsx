import { Errored, For, Loading, Show, createEffect, createSignal, lazy } from 'solid-js';
import { Plus } from 'lucide';
import type { DataClient } from '../data/client';
import { createPhone } from '../lib/phone';
import { APP_VERSION } from '../lib/version';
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
import { createWidgetEnv, type WidgetEnvDeps } from '../widgets/env';
import { createHistoryCursor } from '../state/historyCursor';
import { createPicks } from '../state/picks';
import type { WidgetLook } from '../widgets/look';
import { widgetModule } from '../widgets/registry';
import { CollapsedZone } from '../windows/CollapsedZone';
import { GroupMenu } from '../windows/GroupMenu';
import { InstrumentPicker } from '../windows/InstrumentPicker';
import { displayTitle } from '../windows/frames';
import { UnknownWidget } from '../windows/placeholders';
import { Icon } from '../ui/Icon';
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
 * zone). A widget's body loads on first use; its settings are in the drawer.
 *
 * On a phone one widget fills the screen, and a bottom bar switches widgets
 * and adds new ones.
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
  const serverNote = () => {
    const r = props.system.runtime();
    return r ? ` · server ${r.version}${r.demo ? ' · demo' : ''}` : '';
  };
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
  const historyCursor = createHistoryCursor();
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
    historyCursor,
    system: props.system,
  };
  let main: HTMLElement | undefined;
  const all = () => props.workspace.active()?.widgets ?? [];
  const visible = () => all().filter((w) => w.is_visible);
  const conn = () => {
    const s = props.health().status;
    return s === 'checking' ? 'warning' : s;
  };

  const phone = createPhone();
  /** The widget a phone shows. */
  const [picked, setPicked] = createSignal<string | null>(null);
  const current = () => visible().find((w) => w.id === picked()) ?? visible()[0];
  // A widget added while looking at this dashboard is the one to show.
  let seen: { dashboard: string | undefined; ids: ReadonlySet<string> } | undefined;
  createEffect(
    () => ({ dashboard: props.workspace.active()?.id, ids: visible().map((w) => w.id) }),
    ({ dashboard, ids }) => {
      if (seen && seen.dashboard === dashboard) {
        const added = ids.find((id) => !seen!.ids.has(id));
        if (added) setPicked(added);
      }
      seen = { dashboard, ids: new Set(ids) };
    },
  );
  const shown = () => {
    if (!phone()) return visible();
    const w = current();
    return w ? [w] : [];
  };
  const connection = () => (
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
  );

  return (
    <div
      class="flex h-full min-h-screen flex-col bg-terminal-bg pr-[var(--pm-dock,0px)] text-terminal-text max-md:h-dvh max-md:min-h-0 max-md:overflow-hidden"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuAt({ x: e.clientX, y: e.clientY });
      }}
    >
      {props.header}
      <main ref={(el) => (main = el)} data-pm-workspace="" class="relative flex-1 p-0 max-md:mt-[var(--pm-banner,0px)] max-md:min-h-0" style={{ height: phone() ? 'auto' : 'calc(100vh - 86px)' }}>
        <For each={shown()}>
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
                fill={phone()}
                onSettings={(widget) => {
                  setSettingsId(widget.id);
                  setSettingsUsed(true);
                  setSettingsOpen(true);
                }}
                onGroupMenu={(widget, anchor) => setPopover({ kind: 'group', widgetId: widget.id, anchor })}
                onInstrumentMenu={(widget, anchor) => setPopover({ kind: 'instrument', widgetId: widget.id, anchor })}
                headerActions={Actions ? <Actions {...env} /> : undefined}
              >
                <Show
                  when={mod()}
                  fallback={<UnknownWidget type={w.type} onRemove={() => void props.bus.widgets.remove(w.id)} />}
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
      <Show when={!phone()}>
        <CollapsedZone widgets={all} bus={props.bus} />
      </Show>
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
        {(at) => <WidgetMenu x={at().x} y={at().y} sheet={phone()} note={phone() ? `Profitmaker ${APP_VERSION}${serverNote()}` : undefined} onClose={() => setMenuAt(null)} workspace={props.workspace} groups={props.groups} bus={props.bus} off={props.offWidgets} features={() => props.system.runtime()?.features} />}
      </Show>
      <Show
        when={phone()}
        fallback={
          <div class="fixed right-[calc(0.5rem+var(--pm-dock,0px))] bottom-2 flex items-center gap-2">
            <div class="flex items-center rounded-ui bg-terminal-accent/30 px-3 py-1 text-xs text-terminal-muted">
              <StatusClock tz={props.prefs.state.tz} />
            </div>
            {connection()}
            <TimezoneToggle
              value={props.prefs.state.tz}
              onChange={(tz: TzValue) => props.prefs.set('tz', tz)}
              unit={props.prefs.state.time_unit}
              onUnit={(unit) => props.prefs.set('time_unit', unit)}
              expandOnHover
            />
          </div>
        }
      >
        <nav class="flex shrink-0 items-stretch border-t border-terminal-border bg-terminal-widget pb-[env(safe-area-inset-bottom)]" aria-label="Widgets" data-pm-phone-bar="">
          <div class="hide-scrollbar flex min-w-0 flex-1 overflow-x-auto">
            <Show when={visible().length === 0}>
              <span class="self-center truncate px-3 text-xs text-terminal-muted">This dashboard is empty</span>
            </Show>
            <For each={visible()}>
              {(w) => (
                <button
                  type="button"
                  data-pm-phone-widget={w.id}
                  aria-current={current()?.id === w.id ? 'true' : undefined}
                  class={['min-h-12 max-w-40 shrink-0 truncate border-t-2 px-3 text-xs', current()?.id === w.id ? 'border-brand text-terminal-text' : 'border-transparent text-terminal-muted']}
                  onClick={() => setPicked(w.id)}
                >
                  {displayTitle(w)}
                </button>
              )}
            </For>
          </div>
          <div class="flex shrink-0 items-center px-2">{connection()}</div>
          <button
            type="button"
            class="flex min-h-12 shrink-0 items-center gap-1 border-l border-terminal-border px-4 text-xs text-terminal-text"
            data-pm-phone-add=""
            onClick={(e) => {
              e.stopPropagation();
              setMenuAt((at) => (at ? null : { x: 0, y: 0 }));
            }}
          >
            <Icon icon={Plus} size={16} />
            <span>Widget</span>
          </button>
        </nav>
      </Show>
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
