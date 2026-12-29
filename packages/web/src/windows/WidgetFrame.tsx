import { Errored, For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Maximize2, Minimize2, Minus, Plus, Search, Settings, X } from 'lucide';
import type { Widget, WidgetPosition } from '@profitmaker/types/contract';
import { dragTo, frameStyle, grabOffset, resizeTo, snapTargets, workArea, type Area, type Point, type Rect, type ResizeDirection } from '@profitmaker/wm-core';
import { freeViewport } from '../lib/viewport';
import type { Groups } from '../state/groups';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import { widgetInfo } from '../widgets/catalog';
import { collapsePatch, defaultTitle, displayTitle, groupSelectorTitle, hasFullInstrument, isTransparentGroup, renameValue, windowsOf } from './frames';
import { trackPointer } from './pointer';

/** A gesture in progress: a drag moves the frame by `transform` only, a resize changes its rect. */
type Live = { kind: 'drag'; x: number; y: number } | { kind: 'resize'; rect: Rect };

export interface WidgetFrameProps {
  widget: Widget;
  /** Every widget of the dashboard (snap targets, collapsed slots). */
  siblings: () => readonly Widget[];
  groups: Groups;
  bus: Bus;
  /** The work area element the frame is positioned in. */
  area: () => HTMLElement | undefined;
  onSettings?: (widget: Widget) => void;
  /** Opens the group menu next to the selector. */
  onGroupMenu?: (widget: Widget, anchor: DOMRect) => void;
  /** Opens the instrument picker next to its button. */
  onInstrumentMenu?: (widget: Widget, anchor: DOMRect) => void;
  /** Extra buttons of the widget in the header, left of the settings button. */
  headerActions?: JSX.Element;
  /** Phone layout: the widget fills the work area. No drag, resize, collapse or maximize; the saved frame is left as it is. */
  fill?: boolean;
  children?: JSX.Element;
}

const HANDLES: ReadonlyArray<{ dir: ResizeDirection; class: string }> = [
  { dir: 'nw', class: 'top-0 left-0 h-3 w-3 cursor-nw-resize bg-terminal-muted/30' },
  { dir: 'ne', class: 'top-0 right-0 h-3 w-3 cursor-ne-resize bg-terminal-muted/30' },
  { dir: 'sw', class: 'bottom-0 left-0 h-3 w-3 cursor-sw-resize bg-terminal-muted/30' },
  { dir: 'se', class: 'bottom-0 right-0 h-3 w-3 cursor-se-resize bg-terminal-muted/30' },
  { dir: 'n', class: 'top-0 right-3 left-3 h-1 cursor-n-resize bg-terminal-muted/20' },
  { dir: 's', class: 'right-3 bottom-0 left-3 h-1 cursor-s-resize bg-terminal-muted/20' },
  { dir: 'w', class: 'top-3 bottom-3 left-0 w-1 cursor-w-resize bg-terminal-muted/20' },
  { dir: 'e', class: 'top-3 right-0 bottom-3 w-1 cursor-e-resize bg-terminal-muted/20' },
];

const px = (v: number | string): string => (typeof v === 'number' ? `${v}px` : v);
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * The window of a widget (its rules are in wm-core):
 * header drag, eight resize handles, snapping inside the work area,
 * collapse, maximize, rename on double click and the header buttons.
 *
 * During a gesture the frame follows the pointer from a local signal, written
 * at most once per frame; a drag changes only `transform`. The store (and
 * the server) get the new frame once, when the pointer goes up. The body is a
 * child that reads none of this, so it does not re-render during a gesture.
 */
export function WidgetFrame(props: WidgetFrameProps) {
  const id = () => props.widget.id;
  const [maximized, setMaximized] = createSignal(false);
  const [live, setLive] = createSignal<Live | null>(null);
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  // The entrance animation runs once: it ends by itself or when a gesture starts, and never comes back.
  const [entering, setEntering] = createSignal(true);
  let preMaximize: Rect | null = null;
  let editingNow = false;
  let header: HTMLDivElement | undefined;
  let titleInput: HTMLInputElement | undefined;
  let stopGesture: (() => void) | undefined;
  onCleanup(() => stopGesture?.());

  const info = () => widgetInfo(props.widget.type);
  const group = () => props.groups.get(props.widget.group_id);
  const collapsed = () => !props.fill && props.widget.is_minimized;
  const showGroupSelector = () => info()?.showGroupSelector ?? props.widget.show_group_selector;
  const hideTitle = () => hasFullInstrument(group());
  const instrumentPair = () => {
    const g = group();
    return g && g.exchange && g.market && g.trading_pair ? g.trading_pair : null;
  };

  const style = createMemo((): JSX.CSSProperties => {
    if (props.fill) return { position: 'absolute', left: '0px', top: '0px', width: '100%', height: '100%', 'z-index': '1' };
    const p = props.widget.position;
    const l = live();
    const rect = l?.kind === 'resize' ? l.rect : { x: p.x, y: p.y, width: p.width, height: p.height };
    const s = frameStyle(rect, p.z_index || 1, { maximized: maximized(), collapsed: collapsed() });
    return {
      left: px(s.left),
      top: px(s.top),
      width: s.width,
      height: s.height,
      'z-index': String(s.zIndex),
      position: s.position,
      transform: l?.kind === 'drag' ? `translate3d(${l.x - p.x}px, ${l.y - p.y}px, 0)` : undefined,
    };
  });

  const area = (): Area => {
    const el = props.area();
    return el ? workArea(el) : { width: window.innerWidth, height: window.innerHeight, top: 0 };
  };
  const targets = () => snapTargets(windowsOf(props.siblings()), id());
  const commit = (rect: Rect) => {
    const p = props.widget.position;
    if (sameRect(rect, p)) return;
    const position: WidgetPosition = { ...p, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    props.bus.widgets.setFrames([{ widget_id: id(), position }]);
  };

  const startDrag = (e: PointerEvent) => {
    if (e.button !== 0 || props.fill || maximized() || collapsed() || !header) return;
    setEntering(false);
    props.bus.widgets.bringToFront(id());
    const p = props.widget.position;
    const size = { width: p.width, height: p.height };
    const offset = grabOffset({ x: e.clientX, y: e.clientY }, p);
    const snapTo = targets();
    const bounds = area();
    const to = (pt: Point) => dragTo(pt, offset, size, snapTo, bounds);
    stopGesture?.();
    stopGesture = trackPointer(e, header, {
      frame: (pt) => {
        const q = to(pt);
        setLive({ kind: 'drag', x: q.x, y: q.y });
      },
      end: (pt, moved) => {
        stopGesture = undefined;
        if (moved) {
          const q = to(pt);
          commit({ ...q, ...size });
        }
        setLive(null);
      },
    });
  };

  const startResize = (e: PointerEvent, dir: ResizeDirection) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setEntering(false);
    props.bus.widgets.bringToFront(id());
    const p = props.widget.position;
    const start: Rect = { x: p.x, y: p.y, width: p.width, height: p.height };
    const startPointer = { x: e.clientX, y: e.clientY };
    const snapTo = targets();
    const bounds = area();
    const to = (pt: Point) => resizeTo(start, startPointer, pt, dir, snapTo, bounds);
    stopGesture?.();
    stopGesture = trackPointer(e, e.currentTarget as HTMLElement, {
      frame: (pt) => setLive({ kind: 'resize', rect: to(pt) }),
      end: (pt, moved) => {
        stopGesture = undefined;
        if (moved) commit(to(pt));
        setLive(null);
      },
    });
  };

  const toggleMaximize = () => {
    if (maximized()) {
      if (preMaximize) commit(preMaximize);
      preMaximize = null;
      setMaximized(false);
    } else {
      const p = props.widget.position;
      preMaximize = { x: p.x, y: p.y, width: p.width, height: p.height };
      setMaximized(true);
    }
  };

  const toggleCollapsed = () => {
    // A maximized widget leaves full screen when collapsed: a collapsed frame has no restore button.
    if (maximized()) {
      preMaximize = null;
      setMaximized(false);
    }
    void props.bus.widgets.update(id(), collapsePatch(props.widget, props.siblings(), freeViewport()));
  };

  // ---- rename -------------------------------------------------------------
  const beginRename = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDraft(displayTitle(props.widget));
    editingNow = true;
    setEditing(true);
  };
  const endRename = (save: boolean) => {
    if (!editingNow) return;
    editingNow = false;
    setEditing(false);
    if (!save) return;
    // The input's own value: a signal write commits on the next microtask, and Enter can follow the last keystroke in the same task.
    const next = renameValue(titleInput?.value ?? draft());
    if (next !== props.widget.user_title) void props.bus.widgets.update(id(), { user_title: next });
  };
  // Collapsed from anywhere (this button, another page, an agent): full screen ends.
  createEffect(
    () => collapsed(),
    (isCollapsed) => {
      if (isCollapsed) {
        preMaximize = null;
        setMaximized(false);
      }
    },
  );
  createEffect(
    () => editing(),
    (on) => {
      if (on && titleInput) {
        titleInput.focus();
        titleInput.select();
      }
    },
  );

  const iconButton = 'rounded-sm p-1 transition-colors hover:bg-terminal-widget/50';

  return (
    <div
      class={['pm-frame', { 'animate-fade-in': entering(), 'border-0': maximized() || props.fill, 'overflow-hidden': collapsed(), 'is-moving': live()?.kind === 'drag', 'is-resizing': live()?.kind === 'resize' }]}
      data-pm-widget={props.widget.id}
      data-pm-widget-type={props.widget.type}
      data-pm-state={maximized() ? 'maximized' : collapsed() ? 'collapsed' : 'normal'}
      style={style()}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setEntering(false);
      }}
      onClick={() => {
        if (!maximized()) props.bus.widgets.bringToFront(id());
      }}
    >
      <div
        ref={(el) => (header = el)}
        class={['widget-header flex items-center justify-between px-3', { 'is-transparent': isTransparentGroup(group()), 'cursor-move': !props.fill && !maximized() && !collapsed() }]}
        data-pm-part="header"
        onPointerDown={startDrag}
      >
        <div class="flex min-w-0 flex-1 items-center space-x-2">
          <Show when={!collapsed() && showGroupSelector()}>
            <div class="flex shrink-0 items-center space-x-2">
              <div class="relative shrink-0">
                <button
                  type="button"
                  data-pm-part="group-selector"
                  class={[
                    'relative flex h-3 w-3 items-center justify-center rounded-full border transition-colors',
                    isTransparentGroup(group()) ? 'border-terminal-muted hover:border-terminal-text' : 'hover:border-terminal-accent',
                  ]}
                  style={{
                    'background-color': isTransparentGroup(group()) ? 'transparent' : group()!.color,
                    'border-color': isTransparentGroup(group()) ? undefined : group()!.color,
                  }}
                  title={groupSelectorTitle(group())}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onGroupMenu?.(props.widget, e.currentTarget.getBoundingClientRect());
                  }}
                >
                  <Show when={isTransparentGroup(group())}>
                    <Icon icon={Plus} size={6} class="text-terminal-muted" />
                  </Show>
                </button>
              </div>
              <div class="flex shrink-0 items-center">
                <button
                  type="button"
                  data-pm-part="instrument"
                  class="flex shrink-0 items-center space-x-2 rounded-sm px-1 py-1 transition-colors hover:bg-terminal-widget/50"
                  title="Search trading instrument"
                  onClick={(e) => props.onInstrumentMenu?.(props.widget, e.currentTarget.getBoundingClientRect())}
                >
                  <Icon icon={Search} size={14} class="shrink-0 text-terminal-muted transition-colors hover:text-terminal-text" />
                  <Show when={instrumentPair()}>{(pair) => <span class="truncate text-xs font-medium text-terminal-text">{pair()}</span>}</Show>
                </button>
              </div>
            </div>
          </Show>
          <Show when={!hideTitle()}>
            <div class="min-w-0 flex-1">
              <Show
                when={editing()}
                fallback={
                  <h3 class="widget-title cursor-pointer truncate text-xs font-medium" data-pm-part="title" title="Double click to edit" onDblClick={beginRename}>
                    {displayTitle(props.widget)}
                  </h3>
                }
              >
                <input
                  ref={(el) => (titleInput = el)}
                  data-pm-part="title-input"
                  type="text"
                  value={draft()}
                  onInput={(e) => setDraft(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') endRename(true);
                    else if (e.key === 'Escape') endRename(false);
                  }}
                  onBlur={() => endRename(true)}
                  class="widget-title w-full min-w-0 border-none bg-transparent text-xs font-medium outline-none"
                  style={{ margin: '0', padding: '0' }}
                />
              </Show>
            </div>
          </Show>
        </div>
        <div class="flex items-center space-x-1">
          <Show when={!collapsed()}>{props.headerActions}</Show>
          <Show when={!collapsed() && info()?.hasSettings}>
            <button
              type="button"
              class={iconButton}
              data-pm-part="settings"
              title="Widget Settings"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.onSettings?.(props.widget);
              }}
            >
              <Icon icon={Settings} size={14} class="widget-icon transition-colors" />
            </button>
          </Show>
          <Show when={!props.fill}>
            <button type="button" class={iconButton} data-pm-part="collapse" title={collapsed() ? 'Expand widget' : 'Collapse widget'} onClick={toggleCollapsed}>
              <Icon icon={Minus} size={14} class="widget-icon transition-colors" />
            </button>
          </Show>
          <Show when={!collapsed() && !props.fill}>
            <button type="button" class={iconButton} data-pm-part="maximize" aria-label={maximized() ? 'Restore widget' : 'Maximize widget'} onClick={toggleMaximize}>
              <Icon icon={maximized() ? Minimize2 : Maximize2} size={14} class="widget-icon transition-colors" />
            </button>
          </Show>
          <button
            type="button"
            class={`widget-icon ${iconButton} hover:!text-terminal-negative`}
            data-pm-part="close"
            aria-label="Close widget"
            onClick={() => void props.bus.widgets.remove(id())}
          >
            <Icon icon={X} size={14} />
          </button>
        </div>
      </div>

      <Show when={!collapsed()}>
        <div
          class={['widget-body overflow-auto bg-terminal-bg', { 'is-padded': props.widget.type !== 'chart' && props.widget.type !== 'trades' }]}
          data-pm-part="body"
        >
          <Errored fallback={(err, reset) => <WidgetError title={`${defaultTitle(props.widget)} stopped working`} error={err()} onRetry={reset} />}>
            {props.children}
          </Errored>
        </div>
      </Show>

      <Show when={!props.fill && !maximized() && !collapsed()}>
        <For each={HANDLES}>
          {(h) => <div class={`pm-resize absolute opacity-0 transition-opacity hover:opacity-50 ${h.class}`} data-pm-resize={h.dir} onPointerDown={(e) => startResize(e, h.dir)} />}
        </For>
      </Show>
    </div>
  );
}

/** A widget that threw: the rest of the dashboard keeps working. */
export function WidgetError(props: { title: string; error: unknown; onRetry: () => void }) {
  const message = () => (props.error instanceof Error ? props.error.message : String(props.error));
  return (
    <div class="m-4 rounded-lg border border-terminal-negative/40 bg-terminal-negative/10 p-6" role="alert">
      <h3 class="mb-4 flex items-center gap-2 text-2xl leading-none font-semibold tracking-tight text-terminal-negative">{props.title}</h3>
      <p class="mb-4 text-terminal-text">The terminal hit an unexpected error. It was caught here, so the rest of your session is intact.</p>
      <div class="mb-4 rounded-lg border border-terminal-negative/30 bg-terminal-negative/10 p-3 text-sm">
        <strong class="text-terminal-text">Error details:</strong>
        <pre class="mt-2 overflow-auto text-terminal-negative">{message()}</pre>
      </div>
      <div class="flex gap-2">
        <button type="button" class="rounded-ui border border-terminal-border px-3 py-1.5 text-sm hover:bg-terminal-accent" onClick={() => props.onRetry()}>
          Try again
        </button>
        <button type="button" class="rounded-ui bg-brand px-3 py-1.5 text-sm text-brand-ink" onClick={() => location.reload()}>
          Reload page
        </button>
      </div>
    </div>
  );
}
