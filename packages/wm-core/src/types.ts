export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Point, Size {}

/** A stored widget position: its rect and, when set, its z-index. */
export interface WindowPosition extends Rect {
  zIndex?: number;
}

/** Edge or corner a resize is dragged by. */
export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * The area widgets are kept in: x runs from 0 to `width`, y from `top` to
 * `height`. Coordinates are the ones widgets are positioned in.
 */
export interface Area {
  width: number;
  height: number;
  top: number;
}

/** The fields of a stored widget that the window rules read. */
export interface WindowLike<P extends WindowPosition = WindowPosition> {
  id: string;
  position: P;
  isMinimized?: boolean;
  preCollapsePosition?: P;
}
