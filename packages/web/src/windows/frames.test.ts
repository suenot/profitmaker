import { describe, expect, it } from 'vitest';
import type { Group, Widget } from '@profitmaker/types/contract';
import { collapsePatch, defaultTitle, displayTitle, fromWm, groupSelectorTitle, hasFullInstrument, isTransparentGroup, renameValue, toWm, windowsOf } from './frames';

const T = 1 as never;
const widget = (over: Partial<Widget> = {}): Widget => ({
  id: 'w1', dashboard_id: 'd1', type: 'chart', default_title: 'Chart', user_title: null,
  position: { x: 20, y: 450, width: 650, height: 330, z_index: 3 }, pre_collapse_position: null, config: {},
  group_id: null, show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T,
  ...over,
});
const group = (over: Partial<Group> = {}): Group => ({
  id: 'g', name: 'Red', color: '#F44336', trading_pair: null, account: null, exchange: null, market: null, description: null, created_ts_us: T, updated_ts_us: T,
  ...over,
});
const viewport = { width: 1600, height: 1000 };

describe('wm-core adapters', () => {
  it('maps z_index to zIndex and back, leaving a missing one out', () => {
    expect(toWm({ x: 1, y: 2, width: 3, height: 4, z_index: 5 })).toEqual({ x: 1, y: 2, width: 3, height: 4, zIndex: 5 });
    expect(toWm({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(fromWm({ x: 1, y: 2, width: 3, height: 4, zIndex: 5 })).toEqual({ x: 1, y: 2, width: 3, height: 4, z_index: 5 });
  });

  it('gives wm-core the collapsed flag of each widget (collapsed ones are no snap targets)', () => {
    expect(windowsOf([widget({ is_minimized: true })])[0]).toMatchObject({ id: 'w1', isMinimized: true });
  });
});

describe('collapsePatch', () => {
  it('collapses into the first slot at the bottom of the window and saves the frame', () => {
    expect(collapsePatch(widget(), [widget()], viewport)).toEqual({
      is_minimized: true,
      position: { x: 800, y: 950, width: 200, height: 40, z_index: 3 },
      pre_collapse_position: { x: 20, y: 450, width: 650, height: 330, z_index: 3 },
    });
  });

  it('takes the next slot when others are collapsed already (E2E collapse: x 905)', () => {
    const other = widget({ id: 'w2', is_minimized: true });
    expect(collapsePatch(widget(), [widget(), other], viewport).position.x).toBe(905);
  });

  it('expands back to the saved frame and clears it', () => {
    const collapsed = widget({ is_minimized: true, position: { x: 800, y: 950, width: 200, height: 40, z_index: 3 }, pre_collapse_position: { x: 20, y: 450, width: 650, height: 330, z_index: 3 } });
    expect(collapsePatch(collapsed, [collapsed], viewport)).toEqual({
      is_minimized: false,
      position: { x: 20, y: 450, width: 650, height: 330, z_index: 3 },
      pre_collapse_position: null,
    });
  });

  it('expands in place when nothing was saved', () => {
    const collapsed = widget({ is_minimized: true });
    expect(collapsePatch(collapsed, [collapsed], viewport)).toEqual({ is_minimized: false, position: collapsed.position, pre_collapse_position: null });
  });
});

describe('title rules', () => {
  it('shows the user title, else the default one', () => {
    expect(displayTitle({ type: 'chart', user_title: null, default_title: 'Chart' })).toBe('Chart');
    expect(displayTitle({ type: 'chart', user_title: 'BTC 1h', default_title: 'Chart' })).toBe('BTC 1h');
  });

  it('names a widget stored with its type as the title (added through the API) from the catalog', () => {
    expect(displayTitle({ type: 'userTradingData', user_title: null, default_title: 'userTradingData' })).toBe('User Trading Data');
    expect(displayTitle({ type: 'userTradingData', user_title: 'Mine', default_title: 'userTradingData' })).toBe('Mine');
    expect(defaultTitle({ type: 'userTradingData', default_title: 'Fills' })).toBe('Fills');
    expect(defaultTitle({ type: 'acme.unknown', default_title: 'acme.unknown' })).toBe('acme.unknown');
  });

  it('saves the trimmed text; an empty one goes back to the default title', () => {
    expect(renameValue('  BTC 1h ')).toBe('BTC 1h');
    expect(renameValue('   ')).toBeNull();
  });

  it('hides titles only for a group with account, exchange, market and pair', () => {
    expect(hasFullInstrument(undefined)).toBe(false);
    expect(hasFullInstrument(group({ exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }))).toBe(false);
    expect(hasFullInstrument(group({ account: 'a', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }))).toBe(true);
  });

  it('names the group in the selector tooltip unless it is transparent', () => {
    expect(groupSelectorTitle(group())).toBe('Group: Red (click to change)');
    expect(groupSelectorTitle(group({ color: 'transparent', name: 'Transparent' }))).toBe('Select group color');
    expect(groupSelectorTitle(undefined)).toBe('Select group color');
    expect(isTransparentGroup(undefined)).toBe(true);
    expect(isTransparentGroup(group())).toBe(false);
  });
});
