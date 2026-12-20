import { describe, expect, it } from 'vitest';
import { accentInk, hslChannels, reactThemes } from './themesPlugin';

const theme = (id: string, name: string) => ({
  id,
  name,
  kind: 'terminal',
  style: { font: 'system-ui', fontNum: 'ui-monospace', radiusControl: 8 },
  dark: ['#181b20', '#22262f', '#f8fafc', '#f8fafc'],
  light: ['#f8fafb', '#ffffff', '#0b111d', '#0b111d'],
  terminal: {
    style: { radiusWindow: 8, headerHeight: 40, windowPadding: 12, windowBorder: true, shadow: true, book: 'classic', tape: 'classic', rowHeight: 24 },
    dark: { muted: '#b6bfc9', border: '#323b4d', raised: '#1d2635', positive: '#19c273', negative: '#e63d48', accentText: '#b6bfc9', chartGrid: '#2b303b', window: '#1e2230f2' },
    light: { muted: '#303a50', border: '#dee6ed', raised: '#f2f5f8', positive: '#19c273', negative: '#e63d48', accentText: '#303a50', chartGrid: '#e7ebef' },
  },
});

const css = `:root[data-theme="graphite"] {\n  --font: x;\n}\n:root[data-theme="graphite"] {\n  color-scheme: light;\n  --accent-ink: #ffffff;\n}\n:root[data-theme="graphite"][data-mode="dark"] {\n  --accent-ink: #0b0b0b;\n}`;

/** HSL channels back to 8-bit RGB, as a browser paints them. */
function rgb(channels: string): number[] {
  const [h, s, l] = channels.replace(/%/g, '').split(' ').map(Number) as [number, number, number];
  const k = (n: number) => (n + h / 30) % 12;
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => l / 100 - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}

describe('React themes from the catalog', () => {
  it('turns hex colors into HSL channels that paint the same color', () => {
    for (const hex of ['#181b20', '#ffffff', '#000000', '#19c273', '#e63d48', '#2a6bff']) {
      const back = rgb(hslChannels(hex)).map((v) => v.toString(16).padStart(2, '0')).join('');
      expect(`#${back}`).toBe(hex);
    }
  });

  it('reads the ink the catalog computed for each mode', () => {
    expect(accentInk(css, 'graphite', 'light')).toBe('#ffffff');
    expect(accentInk(css, 'graphite', 'dark')).toBe('#0b0b0b');
    expect(accentInk(css, 'onyx', 'dark')).toBeUndefined();
  });

  it('keeps the old preset ids, names a new theme in both modes, and styles :root with the default', () => {
    const out = reactThemes([theme('graphite', 'Graphite'), theme('gold', 'Gold'), theme('aurora', 'Aurora')] as never, css);
    expect(out.presets.map((p) => [p.id, p.label, p.mode])).toEqual([
      ['dark', 'Graphite', 'dark'],
      ['gold', 'Gold', 'dark'],
      ['aurora', 'Aurora', 'dark'],
      ['light', 'Light', 'light'],
      ['gold-light', 'Gold light', 'light'],
      ['aurora-light', 'Aurora light', 'light'],
    ]);
    expect(out.presets[0]!.widgets).toEqual({ book: 'classic', tape: 'classic', rowHeight: 24 });
    expect(out.css).toContain(':root,\n  [data-theme="dark"] {');
    expect(out.css).toContain('--terminal-bg: 217.5 14.29% 10.98%;');
    expect(out.css).toContain('--palette-window: #1e2230f2;');
    expect(out.css).toContain('--terminal-brand-ink: 0 0% 4.31%;');
    // Border and shadow stay on: the React defaults apply, and a value the
    // catalog leaves out is reset, so no other theme's value leaks in.
    expect(out.css).toContain('--palette-shadow: initial;');
    const goldDark = out.css.slice(out.css.indexOf('[data-theme="gold"] {'), out.css.indexOf('}', out.css.indexOf('[data-theme="gold"] {')));
    expect(goldDark).toContain('--palette-window: #1e2230f2;');
    const graphiteLight = out.css.slice(out.css.indexOf('[data-theme="light"] {'), out.css.indexOf('}', out.css.indexOf('[data-theme="light"] {')));
    expect(graphiteLight).toContain('--palette-window: initial;');
  });

  it('refuses a catalog without the default theme', () => {
    expect(() => reactThemes([theme('gold', 'Gold')] as never, css)).toThrow(/graphite/);
  });
});
