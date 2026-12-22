import type { Group, Widget, WidgetPosition } from '@profitmaker/types/contract';
import { toggleCollapse, type Size, type WindowLike, type WindowPosition } from '@profitmaker/wm-core';
import { widgetInfo } from '../widgets/catalog';

/**
 * The window rules of wm-core on contract widgets. wm-core speaks the React
 * client's shape (zIndex, isMinimized, preCollapsePosition); the contract is
 * snake_case. These adapters are the only place the two meet.
 */

export const toWm = (p: WidgetPosition): WindowPosition =>
  p.z_index === undefined ? { x: p.x, y: p.y, width: p.width, height: p.height } : { x: p.x, y: p.y, width: p.width, height: p.height, zIndex: p.z_index };

export const fromWm = (p: WindowPosition): WidgetPosition =>
  p.zIndex === undefined ? { x: p.x, y: p.y, width: p.width, height: p.height } : { x: p.x, y: p.y, width: p.width, height: p.height, z_index: p.zIndex };

/** The widgets of a dashboard as wm-core windows (snap targets). */
export const windowsOf = (widgets: readonly Widget[]): WindowLike[] =>
  widgets.map((w) => ({ id: w.id, position: toWm(w.position), isMinimized: w.is_minimized }));

export interface CollapsePatch {
  is_minimized: boolean;
  position: WidgetPosition;
  pre_collapse_position: WidgetPosition | null;
}

/**
 * The fields to write when the collapse button (or a chip of the collapsed
 * zone) is pressed: collapse into the next slot at the bottom of the window,
 * or expand back to the saved frame. `viewport` is the browser window, as in
 * the React client: the slot is a parking place under the collapsed zone.
 */
export function collapsePatch(widget: Widget, siblings: readonly Widget[], viewport: Size): CollapsePatch {
  const collapsedCount = siblings.filter((w) => w.id !== widget.id && w.is_minimized).length;
  const pre = widget.pre_collapse_position ? toWm(widget.pre_collapse_position) : undefined;
  const next = toggleCollapse({ position: toWm(widget.position), isMinimized: widget.is_minimized, ...(pre ? { preCollapsePosition: pre } : {}) }, collapsedCount, viewport);
  const preNext = 'preCollapsePosition' in next ? next.preCollapsePosition : pre;
  return {
    is_minimized: next.isMinimized ?? widget.is_minimized,
    position: next.position ? fromWm(next.position) : { ...widget.position },
    pre_collapse_position: preNext ? fromWm(preNext) : null,
  };
}

/**
 * The title a widget has before a rename. A widget added through the API
 * without a title is stored with its type there: the catalog knows its name.
 */
export const defaultTitle = (w: Pick<Widget, 'type' | 'default_title'>): string =>
  w.default_title && w.default_title !== w.type ? w.default_title : (widgetInfo(w.type)?.title ?? w.type);

/** The title on screen: the user's, else the default one. */
export const displayTitle = (w: Pick<Widget, 'type' | 'user_title' | 'default_title'>): string => w.user_title || defaultTitle(w);

/** What a rename saves: the trimmed text, or null (back to the default title) when it is empty. */
export const renameValue = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/** A group with an account, exchange, market and pair hides the widget titles. */
export const hasFullInstrument = (g: Group | undefined): boolean => Boolean(g && g.account && g.exchange && g.market && g.trading_pair);

/** Widgets outside a color group have a transparent header. */
export const isTransparentGroup = (g: Group | undefined): boolean => !g || g.color === 'transparent';

/** English names of the group colors, as the React client shows them. */
export const GROUP_COLOR_NAMES: Readonly<Record<string, string>> = {
  transparent: 'Transparent',
  '#00BCD4': 'Cyan',
  '#F44336': 'Red',
  '#9C27B0': 'Purple',
  '#2196F3': 'Blue',
  '#4CAF50': 'Green',
  '#FF9800': 'Orange',
  '#E91E63': 'Pink',
};

/** The tooltip of the group selector. */
export const groupSelectorTitle = (g: Group | undefined): string =>
  g && g.color !== 'transparent' ? `Group: ${g.name} (click to change)` : 'Select group color';
