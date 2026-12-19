import { describe, expect, test } from 'bun:test';
import { snapPosition, snapTargets, type Area, type Rect } from '../src';

const area: Area = { width: 1000, height: 800, top: 0 };
const other: Rect = { x: 400, y: 300, width: 200, height: 100 };

describe('snapPosition: area edges', () => {
  test.each([
    // [case, x, y, width, height, expected]
    ['left edge within 8 px', 5, 400, 100, 100, { x: 0, y: 400 }],
    ['left edge from the outside', -7, 400, 100, 100, { x: 0, y: 400 }],
    ['exactly 8 px does not snap', 8, 400, 100, 100, { x: 8, y: 400 }],
    ['right edge', 695, 400, 300, 100, { x: 700, y: 400 }],
    ['right edge at 8 px does not snap', 692, 400, 300, 100, { x: 692, y: 400 }],
    ['top edge', 400, 7, 100, 100, { x: 400, y: 0 }],
    ['top edge at 8 px does not snap', 400, 8, 100, 100, { x: 400, y: 8 }],
    ['bottom edge', 400, 595, 100, 200, { x: 400, y: 600 }],
    ['corner snaps on both axes', 3, 596, 100, 200, { x: 0, y: 600 }],
  ] as const)('%s', (_case, x, y, w, h, expected) => {
    expect(snapPosition(x, y, w, h, [], area)).toEqual(expected);
  });

  test('top edge is the area top, not 0', () => {
    expect(snapPosition(400, 90, 100, 100, [], { ...area, top: 86 })).toEqual({ x: 400, y: 86 });
  });
});

describe('snapPosition: edges of other widgets', () => {
  test.each([
    ['left to left', 404, 600, 100, 50, { x: 400, y: 600 }],
    ['left to right', 596, 600, 100, 50, { x: 600, y: 600 }],
    ['right to left', 295, 600, 100, 50, { x: 300, y: 600 }],
    ['right to right', 497, 600, 100, 50, { x: 500, y: 600 }],
    ['top to top', 100, 303, 100, 50, { x: 100, y: 300 }],
    ['top to bottom', 100, 396, 100, 50, { x: 100, y: 400 }],
    ['bottom to top', 100, 245, 100, 50, { x: 100, y: 250 }],
    ['bottom to bottom', 100, 347, 100, 50, { x: 100, y: 350 }],
  ] as const)('%s', (_case, x, y, w, h, expected) => {
    expect(snapPosition(x, y, w, h, [other], area)).toEqual(expected);
  });
});

describe('snapPosition: the last match wins', () => {
  test('another widget beats the area edge', () => {
    const near: Rect = { x: 5, y: 500, width: 100, height: 100 };
    expect(snapPosition(3, 200, 100, 100, [near], area)).toEqual({ x: 5, y: 200 });
  });

  test('a later widget beats an earlier one', () => {
    const a: Rect = { x: 100, y: 500, width: 100, height: 100 };
    const b: Rect = { x: 104, y: 500, width: 100, height: 100 };
    expect(snapPosition(102, 200, 100, 100, [a, b], area).x).toBe(104);
    expect(snapPosition(102, 200, 100, 100, [b, a], area).x).toBe(100);
  });

  test('inside one widget, right to left beats left to left', () => {
    // A 4 px wide rect at x 402: left to left gives 400, right to left gives 396.
    expect(snapPosition(402, 600, 4, 50, [other], area).x).toBe(396);
  });
});

describe('snapTargets', () => {
  const widgets = [
    { id: 'a', position: { x: 1, y: 2, width: 3, height: 4, zIndex: 5 } },
    { id: 'b', position: { x: 10, y: 20, width: 30, height: 40 } },
    { id: 'c', position: { x: 100, y: 200, width: 200, height: 40 }, isMinimized: true },
  ];

  test('every other widget that is not collapsed', () => {
    expect(snapTargets(widgets, 'a')).toEqual([widgets[1]!.position]);
  });

  test('a collapsed widget snaps to the others like any widget', () => {
    expect(snapTargets(widgets, 'c')).toEqual([widgets[0]!.position, widgets[1]!.position]);
  });

  test('an unknown id returns every widget that is not collapsed', () => {
    expect(snapTargets(widgets, 'zzz')).toHaveLength(2);
  });
});
