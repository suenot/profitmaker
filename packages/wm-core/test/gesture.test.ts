import { describe, expect, test } from 'bun:test';
import { clampPosition, dragTo, grabOffset, resizeTo, workArea, type Area, type Rect, type ResizeDirection } from '../src';

const area: Area = { width: 1000, height: 800, top: 0 };

describe('clampPosition', () => {
  test.each([
    ['inside stays', 100, 100, { x: 100, y: 100 }],
    ['past the right and bottom', 900, 700, { x: 700, y: 600 }],
    ['past the left and top', -50, -50, { x: 0, y: 0 }],
  ] as const)('%s', (_case, x, y, expected) => {
    expect(clampPosition(x, y, { width: 300, height: 200 }, area)).toEqual(expected);
  });

  test('a widget larger than the area sits at 0 / top', () => {
    expect(clampPosition(50, 50, { width: 1200, height: 900 }, { ...area, top: 86 })).toEqual({ x: 0, y: 86 });
  });

  test('y never goes above the area top', () => {
    expect(clampPosition(10, 20, { width: 300, height: 200 }, { ...area, top: 86 })).toEqual({ x: 10, y: 86 });
  });
});

describe('workArea', () => {
  test('the client size of the work area, from its top-left corner', () => {
    expect(workArea({ clientWidth: 1600, clientHeight: 951 })).toEqual({ width: 1600, height: 951, top: 0 });
  });

  test('a drag stops at the bottom of the work area, not of the window', () => {
    // E2E drag-snap: a 1600 x 1000 window with a 49 px tab bar over the work area.
    const p = dragTo({ x: 900, y: 1400 }, { x: 10, y: 5 }, { width: 400, height: 330 }, [], workArea({ clientWidth: 1600, clientHeight: 951 }));
    expect(p.y).toBe(951 - 330);
  });
});

describe('grabOffset', () => {
  test('pointer minus position', () => {
    expect(grabOffset({ x: 510, y: 405 }, { x: 500, y: 400 })).toEqual({ x: 10, y: 5 });
  });
});

describe('dragTo', () => {
  const size = { width: 300, height: 200 };
  const offset = { x: 10, y: 5 };

  test.each([
    ['moves with the pointer', { x: 510, y: 405 }, { x: 500, y: 400 }],
    ['clamped on the right, then snapped to the edge', { x: 2000, y: 405 }, { x: 700, y: 400 }],
    ['clamped on the left and top', { x: -50, y: -50 }, { x: 0, y: 0 }],
    ['clamped at the bottom', { x: 510, y: 2000 }, { x: 500, y: 600 }],
  ] as const)('%s', (_case, pointer, expected) => {
    expect(dragTo(pointer, offset, size, [], area)).toEqual(expected);
  });

  test('a snap after the clamp can move the widget past the area edge', () => {
    const target: Rect = { x: 803, y: 0, width: 200, height: 100 };
    // Clamped to x 700; its right edge (1000) is 3 px from the target's right edge (1003).
    expect(dragTo({ x: 2000, y: 405 }, offset, size, [target], area)).toEqual({ x: 703, y: 400 });
  });

  test('snaps to another widget', () => {
    const target: Rect = { x: 100, y: 100, width: 200, height: 100 };
    // Left edge lands 4 px right of the target's right edge (300).
    expect(dragTo({ x: 314, y: 505 }, offset, size, [target], area)).toEqual({ x: 300, y: 500 });
  });
});

describe('resizeTo: eight directions from 100,100 400x300', () => {
  const start: Rect = { x: 100, y: 100, width: 400, height: 300 };
  const from = { x: 500, y: 400 };

  test.each([
    ['e grows', 'e', 50, 0, { x: 100, y: 100, width: 450, height: 300 }],
    ['e stops at the minimum width', 'e', -300, 0, { x: 100, y: 100, width: 250, height: 300 }],
    ['s grows', 's', 0, 60, { x: 100, y: 100, width: 400, height: 360 }],
    ['s stops at the minimum height', 's', 0, -200, { x: 100, y: 100, width: 400, height: 150 }],
    ['n grows upward', 'n', 0, -40, { x: 100, y: 60, width: 400, height: 340 }],
    ['n stops where the height is minimal', 'n', 0, 200, { x: 100, y: 250, width: 400, height: 150 }],
    ['w grows leftward', 'w', -30, 0, { x: 70, y: 100, width: 430, height: 300 }],
    ['w stops where the width is minimal', 'w', 200, 0, { x: 250, y: 100, width: 250, height: 300 }],
    ['ne', 'ne', 20, -20, { x: 100, y: 80, width: 420, height: 320 }],
    ['nw', 'nw', -20, -20, { x: 80, y: 80, width: 420, height: 320 }],
    ['se', 'se', 20, 20, { x: 100, y: 100, width: 420, height: 320 }],
    ['sw', 'sw', -20, 20, { x: 80, y: 100, width: 420, height: 320 }],
    ['ignores the axis a side edge does not own', 'e', 50, 70, { x: 100, y: 100, width: 450, height: 300 }],
  ] as const)('%s', (_case, direction, dx, dy, expected) => {
    expect(resizeTo(start, from, { x: from.x + dx, y: from.y + dy }, direction as ResizeDirection, [], area)).toEqual(expected);
  });

  test('only the position is clamped; the size keeps growing past the area', () => {
    expect(resizeTo(start, from, { x: 0, y: -100 }, 'nw', [], area)).toEqual({ x: 0, y: 0, width: 900, height: 800 });
  });

  test('a snapped edge shifts the whole widget instead of resizing it', () => {
    const target: Rect = { x: 560, y: 600, width: 200, height: 100 };
    // Right edge at 555 is 5 px from the target's left edge (560): x moves to 105, width stays 455.
    expect(resizeTo(start, from, { x: 555, y: 400 }, 'e', [target], area)).toEqual({ x: 105, y: 100, width: 455, height: 300 });
  });
});
