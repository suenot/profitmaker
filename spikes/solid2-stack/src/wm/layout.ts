import { createContext, createStore, reconcile } from 'solid-js';
import { nextZIndex, type Rect } from '@profitmaker/wm-core';

export type WindowKind = 'trades' | 'chart' | 'notes';

export interface WindowState {
  id: string;
  kind: WindowKind;
  title: string;
  position: Rect;
  zIndex: number;
}

export interface LayoutState {
  version: 1;
  windows: WindowState[];
}

export function defaultLayout(): LayoutState {
  return {
    version: 1,
    windows: [
      { id: 'w-trades', kind: 'trades', title: 'Trades', position: { x: 20, y: 80, width: 380, height: 420 }, zIndex: 1 },
      { id: 'w-chart', kind: 'chart', title: 'Chart', position: { x: 440, y: 80, width: 620, height: 420 }, zIndex: 2 },
      { id: 'w-notes', kind: 'notes', title: 'Notes', position: { x: 20, y: 540, width: 380, height: 180 }, zIndex: 3 },
    ],
  };
}

/** Layout store with draft-style actions; one instance per app, handed down by LayoutContext. */
export function createLayout(initial: LayoutState) {
  const [layout, setLayout] = createStore<LayoutState>(structuredClone(initial));
  const find = (d: LayoutState, id: string) => d.windows.find((w) => w.id === id);
  const actions = {
    bringToFront(id: string) {
      setLayout((d) => {
        const w = find(d, id);
        if (w) w.zIndex = nextZIndex(d.windows.map((x) => x.zIndex));
      });
    },
    move(id: string, x: number, y: number) {
      setLayout((d) => {
        const w = find(d, id);
        if (w) {
          w.position.x = x;
          w.position.y = y;
        }
      });
    },
    resize(id: string, r: Rect) {
      setLayout((d) => {
        const w = find(d, id);
        if (!w) return;
        // Assign leaves on the draft: a fresh object would re-run every reader of position.
        w.position.x = r.x;
        w.position.y = r.y;
        w.position.width = r.width;
        w.position.height = r.height;
      });
    },
    reset(next: LayoutState) {
      // Keyed by window id: unchanged windows keep their proxies and readers.
      setLayout(reconcile(structuredClone(next)));
    },
  };
  return [layout, actions] as const;
}

export type LayoutCtx = ReturnType<typeof createLayout>;
export const LayoutContext = createContext<LayoutCtx>();
