import { For, useContext } from 'solid-js';
import type { JSX } from '@solidjs/web';
import {
  dragTo,
  frameStyle,
  grabOffset,
  resizeTo,
  snapTargets,
  type Area,
  type Point,
  type Rect,
  type ResizeDirection,
} from '@profitmaker/wm-core';
import { LayoutContext, type WindowState } from './layout';

const DIRECTIONS: readonly ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const HANDLE: Record<ResizeDirection, string> = {
  n: 'top-0 left-2 right-2 h-1.5 cursor-n-resize',
  s: 'bottom-0 left-2 right-2 h-1.5 cursor-s-resize',
  e: 'right-0 top-2 bottom-2 w-1.5 cursor-e-resize',
  w: 'left-0 top-2 bottom-2 w-1.5 cursor-w-resize',
  ne: 'right-0 top-0 h-2.5 w-2.5 cursor-ne-resize',
  nw: 'left-0 top-0 h-2.5 w-2.5 cursor-nw-resize',
  se: 'right-0 bottom-0 h-2.5 w-2.5 cursor-se-resize',
  sw: 'left-0 bottom-0 h-2.5 w-2.5 cursor-sw-resize',
};

/** One pointer gesture with capture; onFrame runs at most once per animation frame. */
function track(e: PointerEvent, onFrame: (p: Point) => void, onEnd: (p: Point) => void): void {
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  let last: Point = { x: e.clientX, y: e.clientY };
  let raf = 0;
  const move = (ev: PointerEvent) => {
    last = { x: ev.clientX, y: ev.clientY };
    if (!raf) {
      raf = requestAnimationFrame(() => {
        raf = 0;
        onFrame(last);
      });
    }
  };
  const end = () => {
    if (raf) cancelAnimationFrame(raf);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', end);
    el.removeEventListener('pointercancel', end);
    onEnd(last);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

export interface WindowFrameProps {
  win: WindowState;
  area: () => Area;
  children?: JSX.Element;
}

/**
 * Window frame on wm-core rules. During a gesture only the frame's inline
 * style changes (transform for a drag); the store is written once, at the end.
 */
export function WindowFrame(props: WindowFrameProps) {
  const [layout, actions] = useContext(LayoutContext);
  let frame!: HTMLDivElement;

  const style = () => {
    const s = frameStyle(props.win.position, props.win.zIndex, { maximized: false, collapsed: false });
    return {
      position: s.position,
      left: String(s.left),
      top: String(s.top),
      width: s.width,
      height: s.height,
      'z-index': String(s.zIndex),
    };
  };

  const onHeaderDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const id = props.win.id;
    const start = { x: props.win.position.x, y: props.win.position.y };
    const size = { width: props.win.position.width, height: props.win.position.height };
    const offset = grabOffset({ x: e.clientX, y: e.clientY }, start);
    const targets = snapTargets(layout.windows, id);
    const area = props.area();
    track(
      e,
      (p) => {
        const next = dragTo(p, offset, size, targets, area);
        frame.style.transform = `translate(${next.x - start.x}px, ${next.y - start.y}px)`;
      },
      (p) => {
        const next = dragTo(p, offset, size, targets, area);
        frame.style.transform = '';
        actions.move(id, next.x, next.y);
      },
    );
  };

  const onHandleDown = (dir: ResizeDirection) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const id = props.win.id;
    const start: Rect = { ...props.win.position };
    const startPointer = { x: e.clientX, y: e.clientY };
    const targets = snapTargets(layout.windows, id);
    const area = props.area();
    const paint = (r: Rect) => {
      frame.style.left = `${r.x}px`;
      frame.style.top = `${r.y}px`;
      frame.style.width = `${r.width}px`;
      frame.style.height = `${r.height}px`;
    };
    track(
      e,
      (p) => paint(resizeTo(start, startPointer, p, dir, targets, area)),
      (p) => {
        const r = resizeTo(start, startPointer, p, dir, targets, area);
        paint(r);
        actions.resize(id, r);
      },
    );
  };

  return (
    <div
      ref={(el) => {
        frame = el;
      }}
      class="flex flex-col overflow-hidden rounded-md border border-terminal-border bg-terminal-surface shadow-xl"
      style={style()}
      data-window={props.win.id}
      onPointerDown={() => actions.bringToFront(props.win.id)}
    >
      <div
        class="flex h-(--widget-header-h) shrink-0 cursor-move touch-none select-none items-center border-b border-terminal-border px-2 text-xs font-medium"
        data-drag-handle
        onPointerDown={onHeaderDown}
      >
        {props.win.title}
      </div>
      <div class="min-h-0 flex-1">{props.children}</div>
      <For each={DIRECTIONS}>
        {(dir) => <div class={['absolute touch-none', HANDLE[dir]]} data-resize={dir} onPointerDown={onHandleDown(dir)} />}
      </For>
    </div>
  );
}
