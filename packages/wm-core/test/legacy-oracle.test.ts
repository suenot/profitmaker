/**
 * Fuzz check against the window logic of the React client as it was before the
 * extraction (v3.13.1: WidgetSimple.tsx, dashboardStore.ts, WidgetMenu.tsx).
 * The legacy functions below are verbatim copies of that code, with
 * window.innerWidth / innerHeight turned into parameters. They are the oracle:
 * wm-core must give the same numbers for any input. When a rule changes on
 * purpose, change the oracle in the same commit.
 *
 * Changed on purpose (#229): the clients pass the work area's size where the
 * legacy code read the window's (the math is the same, so only the callers
 * changed), and collapsed widgets are no longer snap targets (the legacy
 * callers below filter them out).
 */
import { describe, expect, test } from 'bun:test';
import {
  collapsedSlot,
  dragTo,
  newWidgetPosition,
  nextZIndex,
  resizeTo,
  snapPosition,
  snapTargets,
  toggleCollapse,
  type ResizeDirection,
  type WindowPosition,
} from '../src';

type Pos = { x: number; y: number; width: number; height: number; zIndex?: number };
type W = { id: string; position: Pos; isMinimized?: boolean; preCollapsePosition?: Pos };

const SNAP_DISTANCE = 8;
const HEADER_HEIGHT = 0;

function legacyApplySnapping(x: number, y: number, width: number, height: number, otherWidgets: W[], vw: number, vh: number) {
  let snappedX = x;
  let snappedY = y;
  const viewportWidth = vw;
  const viewportHeight = vh;
  if (Math.abs(x) < SNAP_DISTANCE) snappedX = 0;
  if (Math.abs(x + width - viewportWidth) < SNAP_DISTANCE) snappedX = viewportWidth - width;
  if (Math.abs(y - HEADER_HEIGHT) < SNAP_DISTANCE) snappedY = HEADER_HEIGHT;
  if (Math.abs(y + height - viewportHeight) < SNAP_DISTANCE) snappedY = viewportHeight - height;
  otherWidgets.forEach((widget) => {
    const wPos = widget.position;
    if (Math.abs(x - wPos.x) < SNAP_DISTANCE) snappedX = wPos.x;
    if (Math.abs(x - (wPos.x + wPos.width)) < SNAP_DISTANCE) snappedX = wPos.x + wPos.width;
    if (Math.abs((x + width) - wPos.x) < SNAP_DISTANCE) snappedX = wPos.x - width;
    if (Math.abs((x + width) - (wPos.x + wPos.width)) < SNAP_DISTANCE) snappedX = wPos.x + wPos.width - width;
    if (Math.abs(y - wPos.y) < SNAP_DISTANCE) snappedY = wPos.y;
    if (Math.abs(y - (wPos.y + wPos.height)) < SNAP_DISTANCE) snappedY = wPos.y + wPos.height;
    if (Math.abs((y + height) - wPos.y) < SNAP_DISTANCE) snappedY = wPos.y - height;
    if (Math.abs((y + height) - (wPos.y + wPos.height)) < SNAP_DISTANCE) snappedY = wPos.y + wPos.height - height;
  });
  return { x: snappedX, y: snappedY };
}

function legacyDrag(clientX: number, clientY: number, dragOffset: { x: number; y: number }, currentSize: { width: number; height: number }, others: W[], vw: number, vh: number) {
  let newX = clientX - dragOffset.x;
  let newY = clientY - dragOffset.y;
  newX = Math.max(0, Math.min(newX, vw - currentSize.width));
  newY = Math.max(HEADER_HEIGHT, Math.min(newY, vh - currentSize.height));
  return legacyApplySnapping(newX, newY, currentSize.width, currentSize.height, others, vw, vh);
}

function legacyResize(
  resizeStartData: { position: { x: number; y: number }; size: { width: number; height: number }; mousePos: { x: number; y: number } },
  clientX: number,
  clientY: number,
  resizeDirection: ResizeDirection,
  others: W[],
  vw: number,
  vh: number,
) {
  const deltaX = clientX - resizeStartData.mousePos.x;
  const deltaY = clientY - resizeStartData.mousePos.y;
  const newPosition = { ...resizeStartData.position };
  const newSize = { ...resizeStartData.size };
  switch (resizeDirection) {
    case 'n':
      newPosition.y = Math.min(resizeStartData.position.y + deltaY, resizeStartData.position.y + resizeStartData.size.height - 150);
      newSize.height = Math.max(150, resizeStartData.size.height - deltaY);
      break;
    case 's':
      newSize.height = Math.max(150, resizeStartData.size.height + deltaY);
      break;
    case 'e':
      newSize.width = Math.max(250, resizeStartData.size.width + deltaX);
      break;
    case 'w':
      newPosition.x = Math.min(resizeStartData.position.x + deltaX, resizeStartData.position.x + resizeStartData.size.width - 250);
      newSize.width = Math.max(250, resizeStartData.size.width - deltaX);
      break;
    case 'ne':
      newPosition.y = Math.min(resizeStartData.position.y + deltaY, resizeStartData.position.y + resizeStartData.size.height - 150);
      newSize.height = Math.max(150, resizeStartData.size.height - deltaY);
      newSize.width = Math.max(250, resizeStartData.size.width + deltaX);
      break;
    case 'nw':
      newPosition.x = Math.min(resizeStartData.position.x + deltaX, resizeStartData.position.x + resizeStartData.size.width - 250);
      newPosition.y = Math.min(resizeStartData.position.y + deltaY, resizeStartData.position.y + resizeStartData.size.height - 150);
      newSize.width = Math.max(250, resizeStartData.size.width - deltaX);
      newSize.height = Math.max(150, resizeStartData.size.height - deltaY);
      break;
    case 'se':
      newSize.width = Math.max(250, resizeStartData.size.width + deltaX);
      newSize.height = Math.max(150, resizeStartData.size.height + deltaY);
      break;
    case 'sw':
      newPosition.x = Math.min(resizeStartData.position.x + deltaX, resizeStartData.position.x + resizeStartData.size.width - 250);
      newSize.width = Math.max(250, resizeStartData.size.width - deltaX);
      newSize.height = Math.max(150, resizeStartData.size.height + deltaY);
      break;
  }
  newPosition.x = Math.max(0, Math.min(newPosition.x, vw - newSize.width));
  newPosition.y = Math.max(HEADER_HEIGHT, Math.min(newPosition.y, vh - newSize.height));
  const snapped = legacyApplySnapping(newPosition.x, newPosition.y, newSize.width, newSize.height, others, vw, vh);
  return { x: snapped.x, y: snapped.y, width: newSize.width, height: newSize.height };
}

function legacyBringToFrontZ(widgets: W[]) {
  return Math.max(...widgets.map((w) => w.position.zIndex || 1)) + 1;
}

function legacyAddWidgetZ(widgets: W[], given: number | undefined) {
  let zIndex = given;
  if (!zIndex || zIndex <= 0) {
    const maxZIndex = widgets.length > 0 ? Math.max(...widgets.map((w) => w.position.zIndex || 1)) : 1;
    zIndex = maxZIndex + 1;
  }
  return zIndex;
}

function legacyNewWidget(size: { width: number; height: number }, vw: number, vh: number) {
  const x = Math.max(20, Math.floor((vw - size.width) / 2));
  const y = Math.max(80, Math.floor((vh - size.height) / 2));
  return { x, y };
}

function legacyToggleMinimized(widgets: W[], widgetId: string, vw: number, vh: number) {
  const widget = widgets.find((w) => w.id === widgetId)!;
  if (widget.isMinimized) {
    if (widget.preCollapsePosition) {
      widget.position = { ...widget.preCollapsePosition };
      widget.preCollapsePosition = undefined;
    }
  } else {
    widget.preCollapsePosition = { ...widget.position };
    const collapsedWidgets = widgets.filter((w) => w.id !== widgetId && w.isMinimized);
    const collapsedIndex = collapsedWidgets.length;
    const viewportWidth = vw;
    const spacing = 10;
    const COLLAPSED_WIDGET_WIDTH = 200;
    const COLLAPSED_WIDGET_HEIGHT = 40;
    const totalWidgetsWidth = collapsedIndex * (COLLAPSED_WIDGET_WIDTH + spacing);
    const x = Math.max(spacing, (viewportWidth - totalWidgetsWidth) / 2 + collapsedIndex * (COLLAPSED_WIDGET_WIDTH + spacing));
    const y = vh - COLLAPSED_WIDGET_HEIGHT - spacing;
    widget.position.x = x;
    widget.position.y = y;
    widget.position.width = COLLAPSED_WIDGET_WIDTH;
    widget.position.height = COLLAPSED_WIDGET_HEIGHT;
  }
  widget.isMinimized = !widget.isMinimized;
  return widget;
}

// Deterministic PRNG (mulberry32), so a failure reproduces.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RUNS = 3000;
const DIRECTIONS: ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function scenario(r: () => number) {
  const int = (lo: number, hi: number) => Math.floor(lo + r() * (hi - lo + 1));
  // Mix of whole and fractional pixels, values near edges, and small viewports.
  const num = (lo: number, hi: number) => (r() < 0.7 ? int(lo, hi) : lo + r() * (hi - lo));
  const vw = int(300, 2600);
  const vh = int(200, 1500);
  const count = int(0, 8);
  const widgets: W[] = Array.from({ length: count }, (_, i) => ({
    id: `w${i}`,
    position: {
      x: num(-20, vw + 20),
      y: num(-20, vh + 20),
      width: num(40, 900),
      height: num(30, 700),
      zIndex: r() < 0.2 ? undefined : int(0, 40),
    },
    isMinimized: r() < 0.3 ? true : r() < 0.5 ? undefined : false,
  }));
  return { int, num, vw, vh, widgets };
}

describe('wm-core matches the React client before the extraction', () => {
  test('drag', () => {
    const r = rng(1);
    for (let i = 0; i < RUNS; i++) {
      const { num, vw, vh, widgets } = scenario(r);
      const size = { width: num(40, 1400), height: num(30, 1000) };
      const offset = { x: num(0, 400), y: num(0, 30) };
      const pointer = { x: num(-300, vw + 300), y: num(-300, vh + 300) };
      const self = widgets[0]?.id ?? 'self';
      const others = widgets.filter((w) => w.id !== self && !w.isMinimized); // #229: collapsed widgets do not snap
      const expected = legacyDrag(pointer.x, pointer.y, offset, size, others, vw, vh);
      const actual = dragTo(pointer, offset, size, snapTargets(widgets, self), { width: vw, height: vh, top: 0 });
      expect(actual).toEqual(expected);
    }
  });

  test('resize, all eight directions', () => {
    const r = rng(2);
    for (let i = 0; i < RUNS; i++) {
      const { int, num, vw, vh, widgets } = scenario(r);
      const start = { x: num(0, vw), y: num(0, vh), width: num(250, 1200), height: num(150, 900) };
      const mousePos = { x: num(0, vw), y: num(0, vh) };
      const pointer = { x: num(-500, vw + 500), y: num(-500, vh + 500) };
      const direction = DIRECTIONS[int(0, 7)]!;
      const self = widgets[0]?.id ?? 'self';
      const others = widgets.filter((w) => w.id !== self && !w.isMinimized); // #229: collapsed widgets do not snap
      const expected = legacyResize(
        { position: { x: start.x, y: start.y }, size: { width: start.width, height: start.height }, mousePos },
        pointer.x, pointer.y, direction, others, vw, vh,
      );
      const actual = resizeTo(start, mousePos, pointer, direction, snapTargets(widgets, self), { width: vw, height: vh, top: 0 });
      expect(actual).toEqual(expected);
    }
  });

  test('snapping alone', () => {
    const r = rng(3);
    for (let i = 0; i < RUNS; i++) {
      const { num, vw, vh, widgets } = scenario(r);
      const x = num(-30, vw + 30);
      const y = num(-30, vh + 30);
      const w = num(10, 900);
      const h = num(10, 700);
      expect(snapPosition(x, y, w, h, widgets.map((o) => o.position), { width: vw, height: vh, top: 0 }))
        .toEqual(legacyApplySnapping(x, y, w, h, widgets, vw, vh));
    }
  });

  test('z-order on bring to front and on add', () => {
    const r = rng(4);
    for (let i = 0; i < RUNS; i++) {
      const { int, widgets } = scenario(r);
      const zs = widgets.map((w) => w.position.zIndex);
      if (widgets.length > 0) expect(nextZIndex(zs)).toBe(legacyBringToFrontZ(widgets));
      const given = r() < 0.5 ? undefined : int(-3, 30);
      const actual = !given || given <= 0 ? nextZIndex(zs) : given;
      expect(actual).toBe(legacyAddWidgetZ(widgets, given));
    }
  });

  test('new widget position', () => {
    const r = rng(5);
    for (let i = 0; i < RUNS; i++) {
      const { num, vw, vh } = scenario(r);
      const size = { width: num(100, 1400), height: num(100, 1000) };
      expect(newWidgetPosition(size, { width: vw, height: vh })).toEqual(legacyNewWidget(size, vw, vh));
    }
  });

  test('collapse and expand', () => {
    const r = rng(6);
    for (let i = 0; i < RUNS; i++) {
      const { int, vw, vh, widgets } = scenario(r);
      if (widgets.length === 0) continue;
      const target = widgets[int(0, widgets.length - 1)]!;
      if (target.isMinimized && r() < 0.7) {
        target.preCollapsePosition = { x: int(0, vw), y: int(0, vh), width: int(250, 800), height: int(150, 600), zIndex: int(1, 30) };
      }
      const legacyWidgets: W[] = structuredClone(widgets);
      const expected = legacyToggleMinimized(legacyWidgets, target.id, vw, vh);

      const collapsedOthers = widgets.filter((w) => w.id !== target.id && w.isMinimized).length;
      const patch = toggleCollapse<WindowPosition>(target, collapsedOthers, { width: vw, height: vh });
      const actual: W = { ...target, ...patch };
      expect(actual).toEqual(expected);
    }
  });

  test('collapsed slot is the legacy formula', () => {
    for (let n = 0; n < 12; n++) {
      for (const vw of [0, 320, 1280, 1921]) {
        const legacyX = Math.max(10, (vw - n * 210) / 2 + n * 210);
        expect(collapsedSlot(n, { width: vw, height: 900 })).toEqual({ x: legacyX, y: 850, width: 200, height: 40 });
      }
    }
  });
});
