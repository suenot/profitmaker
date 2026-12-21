import type { CatalogTheme } from './catalog';
import { readColors } from '../widgets/chart/palette';

/**
 * Appearance: the theme (from the catalog) and the viewer's own choices on top
 * of it. The choice is kept in prefs.appearance; applying it sets data
 * attributes on <html> that the stylesheet reads, so no color is written in
 * TypeScript.
 */

export type ThemeMode = 'dark' | 'light';
export type ColorMode = ThemeMode | 'system';

export const ACCENTS = [
  { id: 'palette', label: 'Theme', swatch: null },
  { id: 'lime', label: 'Lime', swatch: '#b9f34c' },
  { id: 'blue', label: 'Blue', swatch: '#3b82f6' },
  { id: 'violet', label: 'Violet', swatch: '#8b5cf6' },
  { id: 'orange', label: 'Orange', swatch: '#f97316' },
  { id: 'pink', label: 'Pink', swatch: '#f9a8b8' },
  { id: 'custom', label: 'Custom', swatch: null },
] as const;
export type AccentId = (typeof ACCENTS)[number]['id'];

export const PRICE_COLORS = [
  { id: 'classic', label: 'Green up', hint: 'Green for growth, red for decline' },
  { id: 'inverted', label: 'Red up', hint: 'As on Chinese, Japanese and Korean markets' },
  { id: 'colorblind', label: 'Blue / orange', hint: 'Readable with red-green colour blindness' },
] as const;
export type PriceColorsId = (typeof PRICE_COLORS)[number]['id'];

export const RADII = [
  { id: 'palette', label: 'Theme' },
  { id: 'none', label: 'Square' },
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'round', label: 'Round' },
] as const;
export type RadiusId = (typeof RADII)[number]['id'];

export const FONTS = [
  { id: 'default', label: 'Theme' },
  { id: 'geist', label: 'Geist' },
  { id: 'mono', label: 'Mono' },
] as const;
export type FontId = (typeof FONTS)[number]['id'];

export const SCALES = [
  { id: 'compact', label: 'Compact' },
  { id: 'default', label: 'Default' },
  { id: 'large', label: 'Large' },
] as const;
export type ScaleId = (typeof SCALES)[number]['id'];

export interface Appearance {
  mode: ColorMode;
  /** Catalog theme whose dark side shows in dark mode. */
  darkTheme: string;
  /** Catalog theme whose light side shows in light mode. */
  lightTheme: string;
  accent: AccentId;
  /** #rrggbb, used when accent is custom. */
  customAccent: string;
  priceColors: PriceColorsId;
  radius: RadiusId;
  font: FontId;
  scale: ScaleId;
  /** Fine film grain over the page. */
  grain: boolean;
}

export const DEFAULT_THEME = 'graphite';

export const DEFAULT_APPEARANCE: Appearance = {
  mode: 'dark',
  darkTheme: DEFAULT_THEME,
  lightTheme: DEFAULT_THEME,
  accent: 'palette',
  customAccent: '#b9f34c',
  priceColors: 'classic',
  radius: 'palette',
  font: 'default',
  scale: 'default',
  grain: false,
};

/**
 * Palette ids of the React client and the catalog theme with that look: its
 * light and dark looks were paired into catalog themes.
 */
const REACT_PALETTES: Record<string, string> = {
  dark: 'graphite',
  light: 'graphite',
  onyx: 'onyx',
  daylight: 'onyx',
  gold: 'gold',
  dusk: 'dusk',
  'ladder-night': 'ladder',
  ladder: 'ladder',
  // retired before the port
  midnight: 'graphite',
  oled: 'graphite',
  amber: 'graphite',
  paper: 'graphite',
};

const pick = <T extends string>(value: unknown, options: readonly { id: T }[], fallback: T): T =>
  options.some((o) => o.id === value) ? (value as T) : fallback;

/** Fills gaps and drops unknown values; reads the React client's palette ids too. */
export function normalizeAppearance(raw: Partial<Record<keyof Appearance, unknown>> | null | undefined, themes: readonly Pick<CatalogTheme, 'id'>[]): Appearance {
  const r = raw ?? {};
  const d = DEFAULT_APPEARANCE;
  const known = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    if (themes.some((t) => t.id === v)) return v;
    const mapped = REACT_PALETTES[v];
    return mapped && themes.some((t) => t.id === mapped) ? mapped : null;
  };
  const fallback = themes.some((t) => t.id === DEFAULT_THEME) ? DEFAULT_THEME : (themes[0]?.id ?? DEFAULT_THEME);
  return {
    mode: r.mode === 'dark' || r.mode === 'light' || r.mode === 'system' ? r.mode : d.mode,
    darkTheme: known(r.darkTheme) ?? fallback,
    lightTheme: known(r.lightTheme) ?? fallback,
    accent: pick(r.accent, ACCENTS, d.accent),
    customAccent: typeof r.customAccent === 'string' && /^#[0-9a-f]{6}$/i.test(r.customAccent) ? r.customAccent : d.customAccent,
    priceColors: pick(r.priceColors, PRICE_COLORS, d.priceColors),
    radius: pick(r.radius, RADII, d.radius),
    font: pick(r.font, FONTS, d.font),
    scale: pick(r.scale, SCALES, d.scale),
    grain: typeof r.grain === 'boolean' ? r.grain : d.grain,
  };
}

export function resolveMode(mode: ColorMode, prefersDark: boolean): ThemeMode {
  return mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
}

export function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return true;
  }
}

/** The theme and mode on screen for this appearance. */
export function resolveTheme(a: Appearance, prefersDark: boolean): { id: string; mode: ThemeMode } {
  const mode = resolveMode(a.mode, prefersDark);
  return { id: mode === 'dark' ? a.darkTheme : a.lightTheme, mode };
}

/** Readable text color on a #rrggbb fill (WCAG luminance). */
export function inkOn(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  // Whichever reads better (WCAG contrast): white wins below a luminance of about 0.18.
  return (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? '#0b0b0b' : '#ffffff';
}

/** Sets the data attributes of an appearance on an element (<html> by default). */
export function applyAppearance(a: Appearance, prefersDark = systemPrefersDark(), root: HTMLElement = document.documentElement): { id: string; mode: ThemeMode } {
  const t = resolveTheme(a, prefersDark);
  const data = root.dataset;
  data.theme = t.id;
  data.mode = t.mode;
  root.classList.remove('dark', 'light');
  root.classList.add(t.mode);
  root.style.colorScheme = t.mode;
  const set = (key: string, value: string | null) => {
    if (value === null) delete data[key];
    else data[key] = value;
  };
  set('accent', a.accent === 'palette' ? null : a.accent);
  set('price', a.priceColors === 'classic' ? null : a.priceColors);
  set('radius', a.radius === 'palette' ? null : a.radius);
  set('font', a.font === 'default' ? null : a.font);
  set('scale', a.scale === 'default' ? null : a.scale);
  set('grain', a.grain ? 'on' : null);
  // Text on solid price-colored buttons (Buy, Sell): black or white, whichever reads better on the up and down colors in force.
  const price = readColors(root, { up: 'var(--price-up)', down: 'var(--price-down)' });
  for (const [name, hex] of [['--price-up-ink', price.up], ['--price-down-ink', price.down]] as const) {
    if (/^#[0-9a-f]{6}/i.test(hex)) root.style.setProperty(name, inkOn(hex.slice(0, 7)));
    else root.style.removeProperty(name);
  }
  if (a.accent === 'custom') {
    root.style.setProperty('--custom-accent', a.customAccent);
    root.style.setProperty('--custom-accent-ink', inkOn(a.customAccent));
  } else {
    root.style.removeProperty('--custom-accent');
    root.style.removeProperty('--custom-accent-ink');
  }
  return t;
}
