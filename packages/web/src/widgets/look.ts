import type { CatalogTheme } from '../appearance/catalog';

export type BookStyle = 'classic' | 'bars' | 'ladder';
export type TapeStyle = 'classic' | 'plain' | 'tinted';

/** How order books and trade tapes draw their rows. */
export interface WidgetLook {
  book: BookStyle;
  tape: TapeStyle;
  /** Row height in px. */
  rowHeight: number;
}

/** A widget's own choice for each look value; an unset value follows the theme. */
export type WidgetLookOverride = Partial<WidgetLook>;

export const BOOK_STYLES: readonly { id: BookStyle; label: string }[] = [
  { id: 'classic', label: 'Rows' },
  { id: 'bars', label: 'Depth bars' },
  { id: 'ladder', label: 'Ladder' },
];

export const TAPE_STYLES: readonly { id: TapeStyle; label: string }[] = [
  { id: 'classic', label: 'Soft tint' },
  { id: 'plain', label: 'Coloured text' },
  { id: 'tinted', label: 'Tinted rows' },
];

/** Row heights a widget can pick instead of the theme's. */
export const ROW_HEIGHTS = [16, 18, 20, 24] as const;

/** The original dark look, for a theme without a terminal style. */
export const DEFAULT_LOOK: WidgetLook = { book: 'classic', tape: 'classic', rowHeight: 24 };

/** The look a terminal theme of the catalog gives books and tapes. */
export function themeLook(theme: Pick<CatalogTheme, 'terminal'> | undefined): WidgetLook {
  const s = theme?.terminal?.style;
  return s ? { book: s.book, tape: s.tape, rowHeight: s.rowHeight } : DEFAULT_LOOK;
}

/** A saved override with unknown values dropped; undefined when nothing is left. */
export function readLookOverride(raw: unknown): WidgetLookOverride | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: WidgetLookOverride = {};
  if (BOOK_STYLES.some((s) => s.id === r.book)) out.book = r.book as BookStyle;
  if (TAPE_STYLES.some((s) => s.id === r.tape)) out.tape = r.tape as TapeStyle;
  if ((ROW_HEIGHTS as readonly unknown[]).includes(r.rowHeight)) out.rowHeight = r.rowHeight as number;
  return Object.keys(out).length ? out : undefined;
}

/** The theme's look with the widget's own choices on top. */
export function resolveLook(preset: WidgetLook, override: WidgetLookOverride | undefined): WidgetLook {
  return {
    book: override?.book ?? preset.book,
    tape: override?.tape ?? preset.tape,
    rowHeight: override?.rowHeight ?? preset.rowHeight,
  };
}
