import { createSignal } from 'solid-js';
import { WIDGET_API_VERSION, type FrontendModule, type WidgetDefinition } from '@profitmaker/module-sdk/v2';
import { request, type ServerTarget } from '../server/http';
import { setModuleWidgets, type ModuleWidgetEntry } from '../widgets/moduleRegistry';
import { satisfies } from './semver';

/** An installed module as GET /api/modules lists it (the fields the host reads). */
export interface ListedModule {
  id: string;
  version: string;
  enabled: boolean;
  error?: string;
  manifest: { minTerminalApi?: string; frontend?: { entry: string; style?: string } };
}

export interface ModuleHostOptions {
  target: ServerTarget;
  /** Module ids the user hid: their bundles are not loaded for this user. */
  hidden: () => readonly string[];
  /** Imports a bundle URL (tests pass their own). */
  importBundle?: (url: string) => Promise<unknown>;
  /** Adds and removes stylesheets (tests pass their own). */
  styles?: { add(id: string, href: string): void; remove(id: string): void };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

const domStyles = {
  add(id: string, href: string) {
    for (const old of document.querySelectorAll(`link[data-module="${CSS.escape(id)}"]`)) old.remove();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.module = id;
    link.href = href;
    document.head.append(link);
  },
  remove(id: string) {
    for (const old of document.querySelectorAll(`link[data-module="${CSS.escape(id)}"]`)) old.remove();
  },
};

/** Why a bundle cannot run here, or null when it is an SDK 2 module of this id. */
export function bundleProblem(id: string, exported: unknown): string | null {
  const m = exported as Partial<FrontendModule> & { register?: unknown } | undefined;
  if (!m || typeof m !== 'object') return 'the bundle has no default export';
  if (m.sdk !== 2) return typeof m.register === 'function' ? 'built with SDK 1 for the React client: rebuild it with @profitmaker/module-sdk 2' : 'the default export is not an SDK 2 module';
  if (m.id !== id) return `the bundle says it is "${String(m.id)}", the manifest says "${id}"`;
  if (!Array.isArray(m.widgets)) return 'the module lists no widgets';
  const bad = (m.widgets as WidgetDefinition[]).find((w) => !w || typeof w.mount !== 'function' || typeof w.type !== 'string' || !w.type.startsWith(`${id}.`));
  return bad ? `widget "${String(bad?.type)}" has no mount() or a type outside "${id}."` : null;
}

/**
 * Loads the frontend of every enabled module the user did not hide: checks
 * that it asks for this widget API, imports its bundle and registers its
 * widgets. A module that fails is recorded with the reason and does not stop
 * the others. `reload()` runs again after a change in the Module Store.
 */
export function createModuleHost(opts: ModuleHostOptions) {
  const importBundle = opts.importBundle ?? ((url: string) => import(/* @vite-ignore */ url) as Promise<unknown>);
  const styles = opts.styles ?? domStyles;
  const [errors, setErrors] = createSignal<Readonly<Record<string, string>>>({});
  const [loaded, setLoaded] = createSignal<readonly string[]>([]);
  /** Imported bundles by id@version: an ES module is imported once a page. */
  const cache = new Map<string, FrontendModule>();
  let run = 0;

  async function load(): Promise<void> {
    const mine = ++run;
    let list: ListedModule[];
    try {
      list = (await request<{ modules: ListedModule[] }>(opts.target, 'GET', '/api/modules')).modules ?? [];
    } catch (err) {
      console.warn('[modules] could not list the modules', err);
      return;
    }
    const hidden = new Set(opts.hidden());
    const base = opts.target.baseUrl().replace(/\/+$/, '');
    const next = new Map<string, ModuleWidgetEntry>();
    const failed: Record<string, string> = {};
    const ok: string[] = [];
    await Promise.all(
      list
        .filter((m) => m.enabled && !m.error && m.manifest.frontend && !hidden.has(m.id))
        .map(async (m) => {
          const range = m.manifest.minTerminalApi ?? '>=1.0.0';
          if (!satisfies(WIDGET_API_VERSION, range)) {
            failed[m.id] = `asks for terminal API ${range}; this terminal has ${WIDGET_API_VERSION}`;
            return;
          }
          try {
            const key = `${m.id}@${m.version}`;
            let mod = cache.get(key);
            if (!mod) {
              const exported = ((await importBundle(`${base}/modules/${encodeURIComponent(m.id)}/bundle.js?v=${encodeURIComponent(m.version)}`)) as { default?: unknown }).default;
              const problem = bundleProblem(m.id, exported);
              if (problem) throw new Error(problem);
              mod = exported as FrontendModule;
              cache.set(key, mod);
            }
            if (m.manifest.frontend?.style) styles.add(m.id, `${base}/modules/${encodeURIComponent(m.id)}/style.css?v=${encodeURIComponent(m.version)}`);
            for (const def of mod.widgets) next.set(def.type, { moduleId: m.id, def });
            ok.push(m.id);
          } catch (err) {
            failed[m.id] = message(err);
          }
        }),
    );
    if (mine !== run) return;
    // Stylesheets of modules no longer loaded go.
    for (const id of loaded()) if (!ok.includes(id)) styles.remove(id);
    setModuleWidgets(next);
    setErrors(failed);
    setLoaded(ok);
  }

  return {
    /** Why a module's frontend did not load, by module id. */
    errors,
    /** Module ids whose widgets are registered. */
    loaded,
    reload: load,
  };
}

export type ModuleHost = ReturnType<typeof createModuleHost>;
