import { describe, expect, it } from 'vitest';
import { mergeBindings } from '../state/hotkeys';
import { isReservedCombo } from './hotkeys';

describe('reserved keys', () => {
  it('keeps the digit keys of the Scalper panes, not Ctrl or Cmd with a digit', () => {
    expect(isReservedCombo('1')).toBe(true);
    expect(isReservedCombo('5')).toBe(true);
    expect(isReservedCombo('6')).toBe(false);
    expect(isReservedCombo('Ctrl+1')).toBe(false);
    expect(isReservedCombo('Shift+1')).toBe(false);
  });

  it('drops a saved binding that is reserved now, so the editor shows the action unbound', () => {
    expect(mergeBindings({ cancelAll: '1', buyMarket: 'B' })).toMatchObject({ cancelAll: null, buyMarket: 'B' });
  });
});
