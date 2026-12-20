import { describe, expect, it } from 'vitest';
import { isReservedCombo } from './hotkeys';

describe('reserved keys', () => {
  it('keeps the digit keys of the Scalper panes, not Ctrl or Cmd with a digit', () => {
    expect(isReservedCombo('1')).toBe(true);
    expect(isReservedCombo('5')).toBe(true);
    expect(isReservedCombo('6')).toBe(false);
    expect(isReservedCombo('Ctrl+1')).toBe(false);
    expect(isReservedCombo('Shift+1')).toBe(false);
  });
});
