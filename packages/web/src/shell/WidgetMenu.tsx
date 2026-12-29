import { For, Show, createMemo, createSignal, flush, onCleanup, onSettled } from 'solid-js';
import { BookOpen, Bug, ChevronRight, Package } from 'lucide';
import { newWidgetPosition, nextZIndex } from '@profitmaker/wm-core';
import { freeViewport } from '../lib/viewport';
import type { Groups } from '../state/groups';
import type { Workspace } from '../state/workspace';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import { offeredWidgets, type WidgetInfo } from '../widgets/catalog';

const MENU_WIDTH = 300;
const SUBMENU_WIDTH = 280;
const PADDING = 20;
const MODULE_STORE = 'system.moduleStore';
const DOCS = 'system.docs';

/**
 * The add-widget menu (right click on the work area). It lists the built-in
 * widgets by category minus those switched off in the Module Store, read from
 * the saved copy of the user's settings, so a switched-off widget is never
 * offered, not even on the first render (parity fix 1).
 */
export function WidgetMenu(props: {
  x: number;
  y: number;
  onClose: () => void;
  workspace: Workspace;
  groups: Groups;
  bus: Bus;
  /** Built-in types the user switched off. */
  off: () => readonly string[];
  /** What the server says it has. */
  features?: () => RuntimeInfo['features'] | undefined;
  dev?: boolean;
  /** Phone layout: a sheet over the bottom bar instead of a menu at the pointer. */
  sheet?: boolean;
  /** The version line, shown under the sheet: a phone has no free corner for it. */
  note?: string;
}) {
  let menu: HTMLDivElement | undefined;
  let submenu: HTMLDivElement | undefined;
  let diagButton: HTMLButtonElement | undefined;
  const [showDiag, setShowDiag] = createSignal(false);
  const [sub, setSub] = createSignal({ x: 0, y: 0, placement: 'right' as 'right' | 'left' | 'bottom' | 'top' });
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;

  const offered = createMemo(() => offeredWidgets({ off: props.off(), dev: props.dev ?? import.meta.env.DEV, features: props.features?.() }));
  const inCategory = (c: WidgetInfo['category']) => offered().filter((w) => w.category === c);
  const pos = () => ({ x: Math.max(0, Math.min(props.x, window.innerWidth - MENU_WIDTH - PADDING)), y: Math.max(0, Math.min(props.y, window.innerHeight - 500)) });

  const placeSubmenu = () => {
    if (!diagButton || !menu) return;
    if (props.sheet) return void setSub({ x: PADDING, y: PADDING, placement: 'top' });
    const main = pos();
    const b = diagButton.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    let x = main.x + MENU_WIDTH;
    let y = b.top - m.top + main.y;
    let placement: 'right' | 'left' | 'bottom' | 'top' = 'right';
    if (x + SUBMENU_WIDTH > window.innerWidth - PADDING) {
      x = main.x - SUBMENU_WIDTH;
      placement = 'left';
      if (x < PADDING) {
        x = main.x;
        y = main.y + m.height;
        placement = 'bottom';
        if (y + 400 > window.innerHeight - PADDING) {
          y = main.y - 400;
          placement = 'top';
          if (y < PADDING) {
            y = PADDING;
            x = Math.min(x, window.innerWidth - SUBMENU_WIDTH - PADDING);
            placement = 'right';
          }
        }
      }
    }
    if (placement === 'right' || placement === 'left') y = Math.max(PADDING, Math.min(y, window.innerHeight - 400 - PADDING));
    setSub({ x, y, placement });
  };

  onSettled(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menu?.contains(t) || submenu?.contains(t)) return;
      // The button that opened the sheet closes it itself.
      if (props.sheet && t instanceof Element && t.closest('[data-pm-phone-add]')) return;
      props.onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  });
  onCleanup(() => {
    if (hoverTimer) clearTimeout(hoverTimer);
  });

  const add = (info: WidgetInfo) => {
    const dash = props.workspace.active();
    if (!dash) return;
    const { x, y } = newWidgetPosition(info.defaultSize, freeViewport());
    const z = nextZIndex(dash.widgets.map((w) => w.position.z_index));
    const transparent = info.needsTransparentGroup ? props.groups.transparent() : undefined;
    props.bus.widgets.add(dash.id, {
      type: info.type,
      position: { x, y, width: info.defaultSize.width, height: info.defaultSize.height, z_index: z },
      default_title: info.title,
      ...(transparent ? { group_id: transparent.id } : {}),
      show_group_selector: info.showGroupSelector,
    });
    props.onClose();
  };

  /** Module Store and docs: focus the open one instead of adding another. */
  const openSingle = (type: string) => {
    const dash = props.workspace.active();
    const existing = dash?.widgets.find((w) => w.type === type);
    if (existing) {
      // A hidden or collapsed one is shown again, at its place before
      // collapsing and on top, in one update (a separate raise could be
      // undone by the update's answer).
      if (!existing.is_visible || existing.is_minimized) {
        const restored = existing.is_minimized && existing.pre_collapse_position;
        const frame = restored ? existing.pre_collapse_position! : existing.position;
        const z = nextZIndex((dash?.widgets ?? []).map((w) => w.position.z_index));
        void props.bus.widgets.update(existing.id, {
          is_visible: true,
          is_minimized: false,
          position: { ...frame, z_index: z },
          ...(restored ? { pre_collapse_position: null } : {}),
        });
      } else {
        props.bus.widgets.bringToFront(existing.id);
      }
      props.onClose();
      return;
    }
    const info = offered().find((w) => w.type === type);
    if (info) add(info);
  };

  const item = (info: WidgetInfo) => (
    <button
      type="button"
      data-pm-menu-item={info.type}
      class="group flex w-full items-center space-x-3 rounded-ui px-3 py-2 text-left text-sm text-terminal-text transition-all duration-200 hover:bg-terminal-accent/60 hover:shadow-sm active:bg-terminal-accent/80"
      onClick={() => add(info)}
    >
      <span class="text-terminal-muted transition-colors duration-200 group-hover:text-terminal-text">
        <Icon icon={info.icon} size={16} />
      </span>
      <span>{info.menuLabel ?? info.title}</span>
    </button>
  );

  const section = (title: string, list: () => WidgetInfo[]) => (
    <Show when={list().length > 0}>
      <div class="mb-3">
        <div class="px-3 py-1 text-xs font-medium uppercase tracking-wide text-terminal-muted/70">{title}</div>
        <div class="space-y-1">
          <For each={list()}>{(w) => item(w)}</For>
        </div>
      </div>
    </Show>
  );

  return (
    <>
      <div
        ref={(el) => (menu = el)}
        data-pm-widget-menu=""
        role="menu"
        class={[
          'pm-add-menu absolute z-[10002] flex flex-col overflow-hidden rounded-lg border border-terminal-border text-terminal-text shadow-lg',
          props.sheet ? 'bg-terminal-bg' : 'bg-terminal-widget/95 backdrop-blur-md',
        ]}
        style={
          props.sheet
            ? { position: 'fixed', left: '8px', right: '8px', bottom: '56px', 'max-height': '70dvh' }
            : { left: `${pos().x}px`, top: `${pos().y}px`, width: `${MENU_WIDTH}px`, 'max-height': `${Math.max(200, window.innerHeight - pos().y - 10)}px` }
        }
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <div class="shrink-0 border-b border-terminal-border/50 px-3 py-2">
          <h3 class="text-sm font-medium">Add Widget</h3>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto p-2">
          {section('Public Data', () => inCategory('public'))}
          {section('Private Data', () => inCategory('private'))}
          {section('Modules', () => inCategory('modules'))}
          <Show when={inCategory('diagnostics').length > 0}>
            <button
              type="button"
              ref={(el) => (diagButton = el)}
              data-pm-menu-submenu="diagnostics"
              class="group flex w-full items-center justify-between rounded-ui px-3 py-2 text-left text-sm text-terminal-text transition-all duration-200 hover:bg-terminal-accent/60"
              onMouseEnter={() => {
                if (hoverTimer) clearTimeout(hoverTimer);
                setShowDiag(true);
                placeSubmenu();
              }}
              onMouseLeave={() => {
                if (hoverTimer) clearTimeout(hoverTimer);
                hoverTimer = setTimeout(() => setShowDiag(false), 300);
              }}
              aria-haspopup="menu"
              aria-expanded={showDiag() ? 'true' : 'false'}
              onClick={() => {
                if (hoverTimer) clearTimeout(hoverTimer);
                setShowDiag(true);
                placeSubmenu();
                flush();
                submenu?.querySelector<HTMLElement>('[data-pm-menu-item]')?.focus();
              }}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight') return;
                e.preventDefault();
                e.currentTarget.click();
              }}
            >
              <span class="flex items-center space-x-3">
                <span class="text-terminal-muted group-hover:text-terminal-text">
                  <Icon icon={Bug} size={16} />
                </span>
                <span>Diagnostics</span>
              </span>
              <Icon icon={ChevronRight} size={14} class={`text-terminal-muted ${sub().placement === 'left' ? 'rotate-180' : ''}`} />
            </button>
          </Show>
          <div class="mt-2 space-y-1 border-t border-terminal-border/50 pt-2">
            <button type="button" data-pm-menu-item={MODULE_STORE} class="group flex w-full items-center space-x-3 rounded-ui px-3 py-2 text-left text-sm hover:bg-terminal-accent/60" onClick={() => openSingle(MODULE_STORE)}>
              <span class="text-terminal-muted group-hover:text-terminal-text">
                <Icon icon={Package} size={16} />
              </span>
              <span>Module Store</span>
            </button>
            <Show when={offered().some((w) => w.type === DOCS)}>
              <button type="button" data-pm-menu-item={DOCS} class="group flex w-full items-center space-x-3 rounded-ui px-3 py-2 text-left text-sm hover:bg-terminal-accent/60" onClick={() => openSingle(DOCS)}>
                <span class="text-terminal-muted group-hover:text-terminal-text">
                  <Icon icon={BookOpen} size={16} />
                </span>
                <span>API &amp; Agents</span>
              </button>
            </Show>
          </div>
        </div>
        <div class="shrink-0 border-t border-terminal-border/50 p-2 px-3 text-xs text-terminal-muted">
          Select a widget to add to the workspace
          <Show when={props.note}>
            <div class="mt-1 text-[10px] opacity-60" data-testid="app-version" data-pm-volatile="env">
              {props.note}
            </div>
          </Show>
        </div>
      </div>
      <Show when={showDiag()}>
        <div
          ref={(el) => (submenu = el)}
          data-pm-submenu="diagnostics"
          class="absolute z-[10003] max-h-[400px] overflow-y-auto rounded-lg border border-terminal-border bg-terminal-widget/95 text-terminal-text shadow-lg backdrop-blur-md"
          style={{ left: `${sub().x}px`, top: `${sub().y}px`, width: `${SUBMENU_WIDTH}px` }}
          onMouseEnter={() => {
            if (hoverTimer) clearTimeout(hoverTimer);
            setShowDiag(true);
          }}
          onMouseLeave={() => setShowDiag(false)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft') return;
            e.preventDefault();
            setShowDiag(false);
            diagButton?.focus();
          }}
        >
          <div class="border-b border-terminal-border/50 px-3 py-2">
            <h3 class="text-sm font-medium">Diagnostics</h3>
          </div>
          <div class="space-y-1 p-2">
            <For each={inCategory('diagnostics')}>{(w) => item(w)}</For>
          </div>
        </div>
      </Show>
    </>
  );
}
