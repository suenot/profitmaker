/**
 * Terminal themes from the themes catalog (themes.marketmaker.cc, kind
 * "terminal"). The build bundles them (vite/themesPlugin.ts); the colors live
 * in the catalog's CSS, selected by data-theme and data-mode on <html>.
 */
export interface CatalogTheme {
  id: string;
  name: string;
  kind: 'terminal';
  note: string;
  /** [bg, surface, accent, text] */
  light: [string, string, string, string];
  dark: [string, string, string, string];
  terminal: {
    style: {
      radiusWindow: number;
      headerHeight: number;
      windowPadding: number;
      windowBorder: boolean;
      shadow: boolean;
      rowFont?: number;
      book: 'classic' | 'bars' | 'ladder';
      tape: 'classic' | 'plain' | 'tinted';
      rowHeight: number;
    };
    light: Record<string, string>;
    dark: Record<string, string>;
  };
}
