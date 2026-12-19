import { SNAP_DISTANCE } from './constants';
import type { Area, Point, Rect, WindowLike } from './types';

/**
 * Rects a widget snaps to: every other widget of the dashboard that is not
 * collapsed. A collapsed widget is parked in its slot at the bottom of the
 * window, so its stored rect is not on screen and attracts nothing.
 */
export function snapTargets(widgets: readonly WindowLike[], selfId: string): Rect[] {
  return widgets.filter((w) => w.id !== selfId && !w.isMinimized).map((w) => w.position);
}

/**
 * Snaps the top-left corner of a `width` x `height` rect at (x, y).
 *
 * Checks run in a fixed order and every match overwrites the previous one, so
 * the last match wins: the area edges (left, right, top, bottom), then each
 * target in order. Per target: left to left, left to right, right to left,
 * right to right; then top to top, top to bottom, bottom to top, bottom to
 * bottom. Only the position moves; the size never changes.
 */
export function snapPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  targets: readonly Rect[],
  area: Area,
  distance: number = SNAP_DISTANCE,
): Point {
  let snappedX = x;
  let snappedY = y;

  if (Math.abs(x) < distance) snappedX = 0;
  if (Math.abs(x + width - area.width) < distance) snappedX = area.width - width;
  if (Math.abs(y - area.top) < distance) snappedY = area.top;
  if (Math.abs(y + height - area.height) < distance) snappedY = area.height - height;

  for (const t of targets) {
    if (Math.abs(x - t.x) < distance) snappedX = t.x;
    if (Math.abs(x - (t.x + t.width)) < distance) snappedX = t.x + t.width;
    if (Math.abs(x + width - t.x) < distance) snappedX = t.x - width;
    if (Math.abs(x + width - (t.x + t.width)) < distance) snappedX = t.x + t.width - width;

    if (Math.abs(y - t.y) < distance) snappedY = t.y;
    if (Math.abs(y - (t.y + t.height)) < distance) snappedY = t.y + t.height;
    if (Math.abs(y + height - t.y) < distance) snappedY = t.y - height;
    if (Math.abs(y + height - (t.y + t.height)) < distance) snappedY = t.y + t.height - height;
  }

  return { x: snappedX, y: snappedY };
}
