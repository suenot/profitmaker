import { createSignal, type Accessor } from 'solid-js';

/**
 * Chart colors from the terminal theme (themes catalog tokens and the price
 * colors setting), resolved to hex: canvas charts take plain colors, not CSS
 * variables, and some append an alpha byte to them.
 */
export interface ChartPalette {
  back: string;
  grid: string;
  text: string;
  textStrong: string;
  border: string;
  up: string;
  down: string;
}

const TOKENS: Record<keyof ChartPalette, string> = {
  back: 'var(--bg)',
  grid: 'var(--chart-grid, var(--border))',
  text: 'var(--muted)',
  textStrong: 'var(--text)',
  border: 'var(--border)',
  up: 'var(--price-up)',
  down: 'var(--price-down)',
};

const hex2 = (n: number) => n.toString(16).padStart(2, '0');

let ctx: CanvasRenderingContext2D | null | undefined;

/** Any CSS color as #rrggbb (or #rrggbbaa when see-through); the input itself where no canvas exists. */
export function toHex(css: string): string {
  if (ctx === undefined) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!ctx) return css;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = '#000';
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${hex2(r!)}${hex2(g!)}${hex2(b!)}${a! < 255 ? hex2(a!) : ''}`;
}

/** A #rrggbb color with an alpha from 0 to 1. */
export function withAlpha(hex: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  return `${hex}${hex2(Math.round(Math.min(1, Math.max(0, alpha)) * 255))}`;
}

/** The theme's chart colors as they apply to `el` (it inherits the theme variables). */
export function readPalette(el: Element): ChartPalette {
  return readColors(el, TOKENS);
}

/** CSS colors (variables included) as they apply to `el`, each as #rrggbb. */
export function readColors<K extends string>(el: Element, tokens: Readonly<Record<K, string>>): Record<K, string> {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  el.appendChild(probe);
  try {
    const out = {} as Record<K, string>;
    for (const key of Object.keys(tokens) as K[]) {
      probe.style.color = '';
      probe.style.color = tokens[key];
      out[key] = toHex(getComputedStyle(probe).color);
    }
    return out;
  } finally {
    probe.remove();
  }
}

/** A #rrggbb color as "r,g,b", for rgba() with an alpha of the caller's. */
export function rgbOf(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  return m ? `${parseInt(m[1]!, 16)},${parseInt(m[2]!, 16)},${parseInt(m[3]!, 16)}` : '128,128,128';
}

let version: Accessor<number> | undefined;

/** The attributes of <html> the chart colors depend on (applyAppearance writes them). */
const THEME_ATTRIBUTES = ['class', 'data-theme', 'data-mode', 'data-price'];

const themeSignature = (root: Element) => THEME_ATTRIBUTES.map((a) => root.getAttribute(a) ?? '').join('|');

/**
 * Moves when the theme, the mode or the price colors change (attributes and
 * classes of <html>), so charts can redraw in the new colors. Rewriting the
 * same values (another appearance setting changed) does not move it.
 */
export function themeVersion(): number {
  if (!version) {
    const [v, setV] = createSignal(0);
    version = v;
    if (typeof MutationObserver !== 'undefined') {
      const root = document.documentElement;
      let last = themeSignature(root);
      new MutationObserver(() => {
        const next = themeSignature(root);
        if (next === last) return;
        last = next;
        setV((n) => n + 1);
      }).observe(root, { attributes: true, attributeFilter: THEME_ATTRIBUTES });
    }
  }
  return version();
}
