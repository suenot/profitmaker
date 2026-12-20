import type { Plugin } from 'vite';
import { catalogLoader, type CatalogTheme } from '../../web/vite/themesPlugin.ts';

/**
 * The React client's themes come from the themes catalog
 * (themes.marketmaker.cc), the single source of palettes, as the SolidJS
 * client's do. The build reads the catalog (packages/web/vite/themesPlugin.ts,
 * with its offline copy) and writes what the React client needs:
 *
 * - the palette blocks of src/index.css, in place of the marker comment.
 *   React keeps colors as HSL channels so Tailwind 3 can add opacity
 *   (hsl(var(--terminal-bg) / 0.5)), so the catalog's hex values are turned
 *   into channels here;
 * - virtual:pm-react-themes: the presets of the theme menu;
 * - the palette list of the pre-paint script in index.html.
 *
 * Every terminal theme of the catalog gives a dark and a light preset. The
 * presets the React client had before the catalog keep their ids and names,
 * so a saved choice still applies.
 */

export const PRESETS_ID = 'virtual:pm-react-themes';
const RESOLVED = '\0' + PRESETS_ID;
export const CSS_MARKER = '/* @pm-react-themes */';
const KNOWN_LINE = /var known = \{[^}]*\};/;

type Mode = 'dark' | 'light';

/** Catalog theme and mode -> the React preset id and name it had before. */
export const LEGACY: Readonly<Record<string, { id: string; label: string }>> = {
  'graphite.dark': { id: 'dark', label: 'Graphite' },
  'graphite.light': { id: 'light', label: 'Light' },
  'onyx.dark': { id: 'onyx', label: 'Onyx' },
  'onyx.light': { id: 'daylight', label: 'Daylight' },
  'gold.dark': { id: 'gold', label: 'Gold' },
  'dusk.dark': { id: 'dusk', label: 'Dusk' },
  'ladder.dark': { id: 'ladder-night', label: 'Ladder night' },
  'ladder.light': { id: 'ladder', label: 'Ladder' },
};
/** The preset a page without a saved choice shows; it also styles :root. */
const DEFAULT_ID = 'dark';

export interface ReactPreset {
  id: string;
  label: string;
  mode: Mode;
  widgets: { book: string; tape: string; rowHeight: number };
}

interface TerminalTheme {
  id: string;
  name: string;
  style: { font: string; fontNum: string; radiusControl: number };
  light: string[];
  dark: string[];
  terminal: {
    style: { radiusWindow: number; headerHeight: number; windowPadding: number; windowBorder: boolean; shadow: boolean; rowFont?: number; book: string; tape: string; rowHeight: number };
    light: Record<string, string | undefined>;
    dark: Record<string, string | undefined>;
  };
}

function rgbaOf(hex: string): [number, number, number, number] {
  const x = hex.replace('#', '');
  const full = x.length <= 4 ? [...x].map((c) => c + c).join('') : x;
  const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), full.length === 8 ? n(6) / 255 : 1];
}

/** #rrggbb as HSL channels ("220 13.04% 10.98%"), precise enough to give back the same color. */
export function hslChannels(hex: string): string {
  const [r, g, b] = rgbaOf(hex).map((v, i) => (i < 3 ? v / 255 : v)) as [number, number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  const f = (v: number) => String(Number(v.toFixed(2)));
  return `${f(h)} ${f(s * 100)}% ${f(l * 100)}%`;
}

/** The ink the catalog computed for text on the accent, read off its stylesheet. */
export function accentInk(css: string, id: string, mode: Mode): string | undefined {
  const selector = mode === 'dark' ? `:root[data-theme="${id}"][data-mode="dark"] {` : `:root[data-theme="${id}"] {`;
  let from = 0;
  for (;;) {
    const at = css.indexOf(selector, from);
    if (at < 0) return undefined;
    const block = css.slice(at, css.indexOf('}', at));
    const ink = /--accent-ink:\s*(#[0-9a-fA-F]{3,8})/.exec(block);
    if (ink) return ink[1];
    from = at + selector.length;
  }
}

/**
 * The React palette variables of one catalog theme in one mode. Each block
 * declares every variable: one the catalog leaves out is `initial`, so the
 * fallback in index.css applies. Without it a value would leak in: Graphite's
 * block also styles :root, and a preview card inherits the page's theme.
 */
export function paletteVars(t: TerminalTheme, mode: Mode, ink: string | undefined): [string, string][] {
  const [bg, surface, accent, text] = t[mode] as [string, string, string, string];
  const c = t.terminal[mode];
  const s = t.terminal.style;
  const vars: [string, string | undefined][] = [
    ['--terminal-bg', hslChannels(bg)],
    ['--terminal-widget', hslChannels(surface)],
    ['--terminal-accent', c.raised && hslChannels(c.raised)],
    ['--terminal-text', hslChannels(text)],
    ['--terminal-muted', c.muted && hslChannels(c.muted)],
    ['--terminal-border', c.border && hslChannels(c.border)],
    ['--palette-positive', c.positive && hslChannels(c.positive)],
    ['--palette-negative', c.negative && hslChannels(c.negative)],
    ['--chart-grid', c.chartGrid && hslChannels(c.chartGrid)],
    ['--terminal-brand', hslChannels(accent)],
    ['--terminal-brand-ink', ink && hslChannels(ink)],
    ['--terminal-brand-text', c.accentText && hslChannels(c.accentText)],
    ['--palette-radius', `${t.style.radiusControl}px`],
    ['--palette-widget-radius', `${s.radiusWindow}px`],
    ['--palette-header-h', `${s.headerHeight}px`],
    ['--palette-header-bg', c.windowHeader],
    ['--palette-header-text', c.windowHeaderText],
    ['--palette-header-muted', c.windowHeaderMuted],
    ['--palette-widget-border', s.windowBorder ? undefined : 'transparent'],
    ['--palette-shadow', s.shadow ? undefined : 'none'],
    ['--palette-widget-pad', `${s.windowPadding}px`],
    ['--palette-window', c.window],
    ['--palette-font', t.style.font],
    ['--palette-num-font', t.style.fontNum],
    ['--palette-row-font', s.rowFont ? `${s.rowFont}px` : undefined],
    // One catalog fill serves the depth bars and the ladder zones alike.
    ['--palette-book-ask-bar', c.bookAsk],
    ['--palette-book-bid-bar', c.bookBid],
    ['--palette-book-ask-zone', c.bookAsk],
    ['--palette-book-bid-zone', c.bookBid],
    ['--palette-book-volume-bar', c.bookVolume],
    ['--palette-book-ask-text', c.bookAskText],
    ['--palette-book-bid-text', c.bookBidText],
  ];
  return vars.map(([k, v]) => [k, typeof v === 'string' && v !== '' ? v : 'initial']);
}

/** The React presets and palette blocks for the catalog's terminal themes. */
export function reactThemes(themes: readonly CatalogTheme[], css: string): { presets: ReactPreset[]; css: string } {
  const presets: ReactPreset[] = [];
  const blocks: string[] = [];
  for (const raw of themes) {
    const t = raw as unknown as TerminalTheme;
    for (const mode of ['dark', 'light'] as const) {
      const legacy = LEGACY[`${t.id}.${mode}`];
      const id = legacy?.id ?? (mode === 'dark' ? t.id : `${t.id}-light`);
      const label = legacy?.label ?? (mode === 'dark' ? t.name : `${t.name} light`);
      const { book, tape, rowHeight } = t.terminal.style;
      presets.push({ id, label, mode, widgets: { book, tape, rowHeight } });
      const selector = id === DEFAULT_ID ? `:root,\n  [data-theme="${id}"]` : `[data-theme="${id}"]`;
      const body = paletteVars(t, mode, accentInk(css, t.id, mode))
        .map(([k, v]) => `    ${k}: ${v};`)
        .join('\n');
      blocks.push(`  /* ${label}: ${t.name}, ${mode} (themes.marketmaker.cc) */\n  ${selector} {\n${body}\n  }`);
    }
  }
  // Dark presets first, then light, as the menu lists them.
  presets.sort((a, b) => (a.mode === b.mode ? 0 : a.mode === 'dark' ? -1 : 1));
  if (!presets.some((p) => p.id === DEFAULT_ID)) throw new Error(`[themes] the catalog has no graphite theme for the default preset "${DEFAULT_ID}"`);
  return { presets, css: blocks.join('\n\n') };
}

export function reactThemesPlugin(opts: { root: string }): Plugin {
  const catalog = catalogLoader(opts);
  let built: Promise<{ presets: ReactPreset[]; css: string }> | null = null;
  const get = () => (built ??= catalog().then(({ themes, css }) => reactThemes(themes, css)));
  return {
    name: 'pm-react-themes',
    enforce: 'pre',
    resolveId(id) {
      return id === PRESETS_ID ? RESOLVED : null;
    },
    async load(id) {
      if (id !== RESOLVED) return null;
      const { presets } = await get();
      return `export const PRESETS = ${JSON.stringify(presets)};`;
    },
    async transform(code, id) {
      if (!id.split('?')[0]!.endsWith('/src/index.css') || !code.includes(CSS_MARKER)) return null;
      const { css } = await get();
      return { code: code.replace(CSS_MARKER, css), map: null };
    },
    async transformIndexHtml(html) {
      const { presets } = await get();
      const known = Object.fromEntries(presets.map((p) => [p.id, p.mode === 'light' ? 1 : 0]));
      return html.replace(KNOWN_LINE, `var known = ${JSON.stringify(known)};`);
    },
  };
}
