// xterm.js 6 for the agent column. It loads when the column first opens: the rest of the page never pays for it.
import type { ITheme, Terminal } from '@xterm/xterm';
import { readColors, withAlpha } from '../widgets/chart/palette';
import { enterPacer, keyRoute, SHIFT_ENTER } from './keys';
import type { Size } from './socket';

export interface AgentTerminal {
  write(bytes: Uint8Array): void;
  /** Clears the screen for another session and reports the size again. */
  reset(): void;
  focus(): void;
  size(): Size;
  /** Reads the colors of the page's theme again. */
  recolor(): void;
  dispose(): void;
}

export interface TerminalCallbacks {
  /** Keys, pastes and mouse reports, as bytes for the program. */
  onInput(bytes: Uint8Array<ArrayBuffer>): void;
  /** The grid has another size; once per distinct size. */
  onSize(size: Size): void;
}

const FONT = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';
/** Frames to wait for a box that can be measured before waiting for its next resize. */
const FIT_TRIES = 40;
const encoder = new TextEncoder();
/** xterm's onBinary gives a byte string (mouse reports that are not UTF-8): one char per byte. */
const bytesOf = (binary: string) => Uint8Array.from(binary, (c) => c.charCodeAt(0) & 0xff);

/** Password managers and autocorrection have nothing to do in a terminal. */
const PLAIN_INPUT: Readonly<Record<string, string>> = {
  autocomplete: 'off',
  autocorrect: 'off',
  autocapitalize: 'off',
  spellcheck: 'false',
  'data-form-type': 'other',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
};

const DARK: ITheme = {
  black: '#3a3a3c', red: '#e5716b', green: '#8cc47a', yellow: '#e5c07b', blue: '#6cb0e6', magenta: '#c792ea', cyan: '#5fc4c4', white: '#d2d2d4',
  brightRed: '#f08c86', brightGreen: '#a6d995', brightYellow: '#f0d08c', brightBlue: '#8cc4f0', brightMagenta: '#d9a6f2', brightCyan: '#80d9d9', brightWhite: '#f5f5f6',
};
const LIGHT: ITheme = {
  black: '#1c1c1e', red: '#c4382f', green: '#3c7a2e', yellow: '#8a6400', blue: '#2a62b8', magenta: '#9440a8', cyan: '#1d7a7a', white: '#848488',
  brightRed: '#d9534a', brightGreen: '#4d9440', brightYellow: '#a67c00', brightBlue: '#3d7ad6', brightMagenta: '#a855c2', brightCyan: '#2a9494', brightWhite: '#9c9ca0',
};

/** 0 for black to 1 for white; the program's colors are picked to read on it. */
export function lightness(hex: string): number {
  const at = (i: number) => parseInt(hex.slice(i, i + 2), 16) || 0;
  return (0.2126 * at(1) + 0.7152 * at(3) + 0.0722 * at(5)) / 255;
}

/** The terminal's colors from the page's theme. */
function readTheme(el: Element): ITheme {
  const c = readColors(el, { background: 'var(--bg)', foreground: 'var(--text)', muted: 'var(--muted)', cursor: 'var(--brand)' });
  return {
    ...(lightness(c.background) < 0.5 ? DARK : LIGHT),
    background: c.background,
    foreground: c.foreground,
    brightBlack: c.muted,
    cursor: c.cursor,
    cursorAccent: c.background,
    selectionBackground: withAlpha(c.cursor, 0.35),
  };
}

/** http(s) only, in a new tab: what a program prints never navigates this page. */
const openLink = (_e: MouseEvent, uri: string) => {
  if (/^https?:\/\//i.test(uri)) window.open(uri, '_blank', 'noopener,noreferrer');
};

/**
 * Creates the terminal in `el`. It fits its box on the frame after a resize,
 * leaves Ctrl+` to the page and sends Shift+Enter as a new line.
 */
export async function mountTerminal(el: HTMLElement, cb: TerminalCallbacks): Promise<AgentTerminal> {
  const [xterm, { FitAddon }, { Unicode11Addon }, { WebLinksAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/addon-unicode11'),
    import('@xterm/addon-web-links'),
    import('@xterm/xterm/css/xterm.css'),
  ]);
  await document.fonts.ready;
  const t: Terminal = new xterm.Terminal({
    // term.unicode (the widths Claude Code's frames need for emoji and CJK) is a proposed API.
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: FONT,
    fontSize: 13,
    lineHeight: 1.2,
    scrollback: 5000,
    // A program picks its colors for its own idea of the background: keep them readable on this one.
    minimumContrastRatio: 4.5,
    theme: readTheme(el),
    linkHandler: { activate: openLink },
  });
  const fit = new FitAddon();
  t.loadAddon(fit);
  t.loadAddon(new Unicode11Addon());
  t.unicode.activeVersion = '11';
  t.loadAddon(new WebLinksAddon(openLink));
  t.attachCustomKeyEventHandler((e) => {
    const route = keyRoute(e);
    if (route === 'program') return true;
    if (route === 'newline') {
      e.preventDefault();
      if (e.type === 'keydown') cb.onInput(encoder.encode(SHIFT_ENTER));
    }
    return false;
  });
  t.onData(enterPacer((d) => cb.onInput(encoder.encode(d))));
  t.onBinary((d) => cb.onInput(bytesOf(d)));
  t.open(el);
  if (t.textarea) {
    t.textarea.setAttribute('aria-label', 'Agent terminal');
    for (const [k, v] of Object.entries(PLAIN_INPUT)) t.textarea.setAttribute(k, v);
  }

  let frame = 0;
  let last = '';
  const measure = (tries: number) => {
    frame = 0;
    const d = fit.proposeDimensions();
    if (!d || !(d.cols > 0) || !(d.rows > 0)) {
      if (tries > 0 && el.getClientRects().length > 0) frame = requestAnimationFrame(() => measure(tries - 1));
      return;
    }
    fit.fit();
    const size = `${t.cols}x${t.rows}`;
    if (size === last) return;
    last = size;
    cb.onSize({ cols: t.cols, rows: t.rows });
  };
  const observer = new ResizeObserver(() => {
    if (!frame) frame = requestAnimationFrame(() => measure(FIT_TRIES));
  });
  observer.observe(el);
  measure(FIT_TRIES);

  return {
    write: (bytes) => t.write(bytes),
    reset() {
      t.reset();
      last = '';
      measure(FIT_TRIES);
    },
    focus: () => t.focus(),
    size: () => ({ cols: t.cols, rows: t.rows }),
    recolor: () => {
      t.options.theme = readTheme(el);
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      t.dispose();
    },
  };
}
