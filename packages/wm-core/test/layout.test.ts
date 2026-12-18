import { describe, expect, test } from 'bun:test';
import {
  collapsedSlot,
  frameStyle,
  newWidgetPosition,
  nextZIndex,
  toggleCollapse,
  type WindowPosition,
} from '../src';

describe('nextZIndex', () => {
  test.each([
    ['empty list', [], 2],
    ['missing value counts as 1', [undefined], 2],
    ['zero counts as 1', [0, 0], 2],
    ['NaN counts as 1', [Number.NaN], 2],
    ['highest plus one', [1, 5, 3], 6],
  ] as const)('%s', (_case, zs, expected) => {
    expect(nextZIndex(zs)).toBe(expected);
  });
});

describe('newWidgetPosition', () => {
  test.each([
    ['centered, rounded down', { width: 800, height: 350 }, { width: 1921, height: 1080 }, { x: 560, y: 365 }],
    ['small viewport keeps 20 px left and 80 px top', { width: 800, height: 350 }, { width: 600, height: 400 }, { x: 20, y: 80 }],
  ] as const)('%s', (_case, size, viewport, expected) => {
    expect(newWidgetPosition(size, viewport)).toEqual(expected);
  });
});

describe('collapsedSlot', () => {
  const viewport = { width: 1920, height: 1080 };

  test.each([
    ['first slot starts at the center', 0, 960],
    ['second slot is 105 px further', 1, 1065],
    ['third slot', 2, 1170],
  ] as const)('%s', (_case, count, x) => {
    expect(collapsedSlot(count, viewport)).toEqual({ x, y: 1030, width: 200, height: 40 });
  });

  test('never closer than 10 px to the left', () => {
    expect(collapsedSlot(0, { width: 0, height: 600 }).x).toBe(10);
  });
});

describe('toggleCollapse', () => {
  const viewport = { width: 1920, height: 1080 };
  const position: WindowPosition = { x: 100, y: 100, width: 400, height: 300, zIndex: 7 };

  test('collapsing saves the position and moves to the slot, keeping the z-index', () => {
    expect(toggleCollapse({ position, isMinimized: false }, 1, viewport)).toEqual({
      isMinimized: true,
      preCollapsePosition: position,
      position: { x: 1065, y: 1030, width: 200, height: 40, zIndex: 7 },
    });
  });

  test('a missing flag counts as expanded', () => {
    expect(toggleCollapse({ position }, 0, viewport).isMinimized).toBe(true);
  });

  test('the saved position is a copy', () => {
    const patch = toggleCollapse({ position, isMinimized: false }, 0, viewport);
    expect(patch.preCollapsePosition).not.toBe(position);
  });

  test('expanding restores the saved position, z-index included, and clears it', () => {
    const collapsed = { x: 960, y: 1030, width: 200, height: 40, zIndex: 12 };
    const patch = toggleCollapse({ position: collapsed, isMinimized: true, preCollapsePosition: position }, 0, viewport);
    expect(patch).toEqual({ isMinimized: false, position, preCollapsePosition: undefined });
    expect('preCollapsePosition' in patch).toBe(true);
  });

  test('expanding with nothing saved changes only the flag', () => {
    const patch = toggleCollapse({ position, isMinimized: true }, 0, viewport);
    expect(patch).toEqual({ isMinimized: false });
    expect(Object.keys(patch)).toEqual(['isMinimized']);
  });
});

describe('frameStyle', () => {
  const rect = { x: 10, y: 20, width: 300, height: 200 };

  test('normal widget', () => {
    expect(frameStyle(rect, 5, { maximized: false, collapsed: false })).toEqual({
      left: '10px', top: '20px', width: '300px', height: '200px', zIndex: 5, position: 'absolute',
    });
  });

  test('collapsed widget is header-high above normal widgets', () => {
    expect(frameStyle(rect, 5, { maximized: false, collapsed: true })).toEqual({
      left: '10px', top: '20px', width: '300px', height: 'var(--widget-header-h)', zIndex: 10000, position: 'absolute',
    });
  });

  test('maximized widget covers the viewport and wins over collapsed', () => {
    expect(frameStyle(rect, 5, { maximized: true, collapsed: true })).toEqual({
      left: 0, top: 0, width: '100vw', height: '100vh', zIndex: 10001, position: 'fixed',
    });
  });
});
