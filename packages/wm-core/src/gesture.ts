import { MIN_HEIGHT, MIN_WIDTH } from './constants';
import { snapPosition } from './snap';
import type { Area, Point, Rect, ResizeDirection, Size } from './types';

/** The size of an element, as the DOM reports it; wm-core reads nothing else. */
export interface ClientSize {
  clientWidth: number;
  clientHeight: number;
}

/**
 * The area widgets are kept in: the work area element they are positioned
 * in (the dashboard's `<main>`), from its top-left corner. Its client size
 * leaves out borders and scrollbars, as absolute positioning does.
 */
export function workArea(el: ClientSize): Area {
  return { width: el.clientWidth, height: el.clientHeight, top: 0 };
}

/**
 * Keeps the top-left corner inside the area: x in [0, width - w], y in
 * [top, height - h]. The lower bound wins, so a widget larger than the area
 * sits at 0 / top. The size is never changed.
 */
export function clampPosition(x: number, y: number, size: Size, area: Area): Point {
  return {
    x: Math.max(0, Math.min(x, area.width - size.width)),
    y: Math.max(area.top, Math.min(y, area.height - size.height)),
  };
}

/** Where the pointer grabbed the widget, relative to its top-left corner. */
export function grabOffset(pointer: Point, position: Point): Point {
  return { x: pointer.x - position.x, y: pointer.y - position.y };
}

/**
 * Position of a widget dragged by its header: the pointer minus the grab
 * offset, clamped to the area, then snapped. The snap runs after the clamp,
 * so it can move the widget past the area edge.
 */
export function dragTo(
  pointer: Point,
  offset: Point,
  size: Size,
  targets: readonly Rect[],
  area: Area,
): Point {
  const p = clampPosition(pointer.x - offset.x, pointer.y - offset.y, size, area);
  return snapPosition(p.x, p.y, size.width, size.height, targets, area);
}

/**
 * Rect of a widget resized by an edge or a corner, computed from the rect and
 * the pointer at the start of the gesture.
 *
 * Width and height stop at MIN_WIDTH x MIN_HEIGHT; a north or west edge stops
 * where the opposite edge keeps that minimum. Then the position (not the
 * size) is clamped to the area and snapped, so an edge that snaps moves the
 * whole widget rather than changing its size.
 */
export function resizeTo(
  start: Rect,
  startPointer: Point,
  pointer: Point,
  direction: ResizeDirection,
  targets: readonly Rect[],
  area: Area,
): Rect {
  const deltaX = pointer.x - startPointer.x;
  const deltaY = pointer.y - startPointer.y;
  let { x, y, width, height } = start;

  if (direction.includes('n')) {
    y = Math.min(start.y + deltaY, start.y + start.height - MIN_HEIGHT);
    height = Math.max(MIN_HEIGHT, start.height - deltaY);
  }
  if (direction.includes('s')) {
    height = Math.max(MIN_HEIGHT, start.height + deltaY);
  }
  if (direction.includes('e')) {
    width = Math.max(MIN_WIDTH, start.width + deltaX);
  }
  if (direction.includes('w')) {
    x = Math.min(start.x + deltaX, start.x + start.width - MIN_WIDTH);
    width = Math.max(MIN_WIDTH, start.width - deltaX);
  }

  const clamped = clampPosition(x, y, { width, height }, area);
  const snapped = snapPosition(clamped.x, clamped.y, width, height, targets, area);
  return { x: snapped.x, y: snapped.y, width, height };
}
