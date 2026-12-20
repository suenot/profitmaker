import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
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

export interface CatalogTheme {
  id: string;
  kind: string;
  [key: string]: unknown;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

/**
 * Reads the terminal themes of the catalog and their stylesheets once per
 * build, falling back to the last good copy under `root`. Also used by the
 * React client's plugin (packages/client/vite/themesPlugin.ts).
 */
export function catalogLoader(opts: { root: string }): () => Promise<{ themes: CatalogTheme[]; css: string }> {
  const base = (process.env.PM_THEMES_URL || 'https://themes.marketmaker.cc').replace(/\/+$/, '');
  const cacheDir = path.join(opts.root, 'node_modules/.cache/pm-themes');
  // One file, replaced atomically: the cache is either the last good catalog or absent.
  const snapshot = path.join(cacheDir, 'snapshot.json');
  let loaded: Promise<{ themes: CatalogTheme[]; css: string }> | null = null;

  async function fetchCatalog(): Promise<{ themes: CatalogTheme[]; css: string }> {
    const all = JSON.parse(await fetchText(`${base}/index/themes.json`)) as CatalogTheme[];
    const themes = all.filter((t) => t.kind === 'terminal');
    if (!themes.length) throw new Error('the catalog has no terminal themes');
    const css = (await Promise.all(themes.map((t) => fetchText(`${base}/css/${t.id}.css`)))).join('\n');
    return { themes, css };
  }

  async function saveSnapshot(data: { themes: CatalogTheme[]; css: string }): Promise<void> {
    try {
      await mkdir(cacheDir, { recursive: true });
      const tmp = `${snapshot}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data));
      await rename(tmp, snapshot);
    } catch (err) {
      console.warn(`[themes] could not cache the catalog: ${String(err)}`);
    }
  }

  async function load() {
    let fetched: { themes: CatalogTheme[]; css: string };
    try {
      fetched = await fetchCatalog();
    } catch (err) {
      try {
        const cached = JSON.parse(await readFile(snapshot, 'utf8')) as { themes: CatalogTheme[]; css: string };
        if (!Array.isArray(cached.themes) || !cached.themes.length || typeof cached.css !== 'string') throw new Error('bad snapshot');
        console.warn(`[themes] ${String(err)}; using the cached catalog`);
        return cached;
      } catch {
        throw new Error(`[themes] cannot read the themes catalog at ${base} and there is no cached copy: ${String(err)}`);
      }
    }
    await saveSnapshot(fetched);
    return fetched;
  }

  return () => (loaded ??= load());
}

export function themesCatalog(opts: { root: string }): Plugin {
  const catalog = catalogLoader(opts);
  return {
    name: 'pm-themes-catalog',
    resolveId(id) {
      if (id === ID) return RESOLVED;
      if (id === CSS_ID) return RESOLVED_CSS;
      return null;
    },
    async load(id) {
      if (id !== RESOLVED && id !== RESOLVED_CSS) return null;
      const { themes, css } = await catalog();
      return id === RESOLVED ? `export const THEMES = ${JSON.stringify(themes)};` : css;
    },
  };
}
