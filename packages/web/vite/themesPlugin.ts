import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * Terminal themes come from the themes catalog (themes.marketmaker.cc), the
 * single source of truth for palettes. The build reads the catalog once and
 * bundles the terminal themes, so the page needs no request to another
 * origin to paint and works in the local install without the internet. A
 * catalog change reaches the terminal with its next build.
 *
 * virtual:pm-themes     -> { THEMES }: catalog entries of kind "terminal"
 * virtual:pm-themes.css -> their stylesheets
 *
 * The last good copy is kept in node_modules/.cache/pm-themes for builds
 * without the internet; PM_THEMES_URL points at another catalog.
 */

const ID = 'virtual:pm-themes';
const CSS_ID = 'virtual:pm-themes.css';
const RESOLVED = '\0' + ID;
const RESOLVED_CSS = '\0' + CSS_ID + '.css';

interface CatalogTheme {
  id: string;
  kind: string;
  [key: string]: unknown;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

export function themesCatalog(opts: { root: string }): Plugin {
  const base = (process.env.PM_THEMES_URL || 'https://themes.marketmaker.cc').replace(/\/+$/, '');
  const cacheDir = path.join(opts.root, 'node_modules/.cache/pm-themes');
  let loaded: Promise<{ themes: CatalogTheme[]; css: string }> | null = null;

  async function load() {
    try {
      const all = JSON.parse(await fetchText(`${base}/index/themes.json`)) as CatalogTheme[];
      const themes = all.filter((t) => t.kind === 'terminal');
      if (!themes.length) throw new Error('the catalog has no terminal themes');
      const css = (await Promise.all(themes.map((t) => fetchText(`${base}/css/${t.id}.css`)))).join('\n');
      await mkdir(cacheDir, { recursive: true });
      await writeFile(path.join(cacheDir, 'themes.json'), JSON.stringify(themes));
      await writeFile(path.join(cacheDir, 'themes.css'), css);
      return { themes, css };
    } catch (err) {
      try {
        const themes = JSON.parse(await readFile(path.join(cacheDir, 'themes.json'), 'utf8')) as CatalogTheme[];
        const css = await readFile(path.join(cacheDir, 'themes.css'), 'utf8');
        console.warn(`[themes] ${String(err)}; using the cached catalog`);
        return { themes, css };
      } catch {
        throw new Error(`[themes] cannot read the themes catalog at ${base} and there is no cached copy: ${String(err)}`);
      }
    }
  }

  return {
    name: 'pm-themes-catalog',
    resolveId(id) {
      if (id === ID) return RESOLVED;
      if (id === CSS_ID) return RESOLVED_CSS;
      return null;
    },
    async load(id) {
      if (id !== RESOLVED && id !== RESOLVED_CSS) return null;
      loaded ??= load();
      const { themes, css } = await loaded;
      return id === RESOLVED ? `export const THEMES = ${JSON.stringify(themes)};` : css;
    },
  };
}
