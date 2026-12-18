import {
  COLLAPSED_HEIGHT,
  COLLAPSED_SPACING,
  COLLAPSED_WIDTH,
  COLLAPSED_Z_INDEX,
  MAXIMIZED_Z_INDEX,
  NEW_WIDGET_MIN_X,
  NEW_WIDGET_MIN_Y,
} from './constants';
import type { Point, Rect, Size, WindowPosition } from './types';

/**
 * z-index that puts a widget above all of `zIndexes`: the highest one plus 1,
 * where a missing or zero value counts as 1. An empty list gives 2.
 */
export function nextZIndex(zIndexes: readonly (number | undefined)[]): number {
  return (zIndexes.length > 0 ? Math.max(...zIndexes.map((z) => z || 1)) : 1) + 1;
}

/** Where a new widget appears: centered in the viewport, rounded down, no closer than 20 px to the left and 80 px to the top. */
export function newWidgetPosition(size: Size, viewport: Size): Point {
  return {
    x: Math.max(NEW_WIDGET_MIN_X, Math.floor((viewport.width - size.width) / 2)),
    y: Math.max(NEW_WIDGET_MIN_Y, Math.floor((viewport.height - size.height) / 2)),
  };
}

/**
 * Slot of a widget being collapsed while `collapsedCount` other widgets of the
 * dashboard are collapsed already: a 200 x 40 bar 10 px above the bottom of
 * the viewport, at x = max(10, (W - n*210) / 2 + n*210). Consecutive slots are
 * 105 px apart, so 200 px bars overlap (kept as is).
 */
export function collapsedSlot(collapsedCount: number, viewport: Size): Rect {
  const step = COLLAPSED_WIDTH + COLLAPSED_SPACING;
  const totalWidgetsWidth = collapsedCount * step;
  return {
    x: Math.max(COLLAPSED_SPACING, (viewport.width - totalWidgetsWidth) / 2 + collapsedCount * step),
    y: viewport.height - COLLAPSED_HEIGHT - COLLAPSED_SPACING,
    width: COLLAPSED_WIDTH,
    height: COLLAPSED_HEIGHT,
  };
}

/** The fields of a widget that collapsing changes. */
export interface CollapseState<P extends WindowPosition = WindowPosition> {
  position: P;
  isMinimized?: boolean;
  preCollapsePosition?: P;
}

/**
 * Fields to assign when the collapse button is pressed.
 *
 * Collapsing saves the position (z-index included) in `preCollapsePosition`
 * and moves the widget to its collapsed slot, keeping the z-index.
 * Expanding puts the saved position back (z-index included) and clears it;
 * with nothing saved, only the flag changes.
 */
export function toggleCollapse<P extends WindowPosition>(
  widget: CollapseState<P>,
  collapsedCount: number,
  viewport: Size,
): Partial<CollapseState<P>> {
  if (widget.isMinimized) {
    if (widget.preCollapsePosition) {
      return { isMinimized: false, position: { ...widget.preCollapsePosition }, preCollapsePosition: undefined };
    }
    return { isMinimized: false };
  }
  return {
    isMinimized: true,
    preCollapsePosition: { ...widget.position },
    position: { ...widget.position, ...collapsedSlot(collapsedCount, viewport) },
  };
}

export interface FrameState {
  maximized: boolean;
  collapsed: boolean;
}

/** Inline style of a widget frame (React style keys; lengths as CSS strings). */
export interface FrameStyle {
  left: number | string;
  top: number | string;
  width: string;
  height: string;
  zIndex: number;
  position: 'fixed' | 'absolute';
}

/**
 * Frame style: a maximized widget is fixed over the whole viewport at z-index
 * 10001; a collapsed one keeps its rect but is header-high, at z-index 10000;
 * any other widget is absolute at its rect and own z-index.
 */
export function frameStyle(rect: Rect, zIndex: number, state: FrameState): FrameStyle {
  const { maximized, collapsed } = state;
  return {
    left: maximized ? 0 : `${rect.x}px`,
    top: maximized ? 0 : `${rect.y}px`,
    width: maximized ? '100vw' : `${rect.width}px`,
    height: maximized ? '100vh' : collapsed ? 'var(--widget-header-h)' : `${rect.height}px`,
    zIndex: maximized ? MAXIMIZED_Z_INDEX : collapsed ? COLLAPSED_Z_INDEX : zIndex,
    position: maximized ? 'fixed' : 'absolute',
  };
}
