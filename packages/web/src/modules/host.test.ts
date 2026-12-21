import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineModule } from '@profitmaker/module-sdk/v2';
import { moduleWidgets } from '../widgets/moduleRegistry';
import { bundleProblem, createModuleHost } from './host';

const mod = (id: string, over: Record<string, unknown> = {}) => ({ id, version: '1.0.0', enabled: true, manifest: { minTerminalApi: '>=2.0.0', frontend: { entry: 'dist/frontend/index.js', style: 'dist/frontend/style.css' } }, ...over });
const widget = (type: string) => ({ type, title: type, defaultSize: { width: 300, height: 200 }, mount: () => () => undefined });

afterEach(() => vi.unstubAllGlobals());

describe('module host', () => {
  it('loads SDK 2 modules, refuses the rest with the reason, and skips hidden ones', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(
        JSON.stringify({
          modules: [
            mod('news'),
            mod('old', { manifest: { minTerminalApi: '>=1.0.0', frontend: { entry: 'x' } } }),
            mod('legacy', { manifest: { minTerminalApi: '^1.0.0', frontend: { entry: 'x' } } }),
            mod('hidden'),
            mod('off', { enabled: false }),
            mod('backend', { manifest: { minTerminalApi: '>=2.0.0' } }),
          ],
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
    const urls: string[] = [];
    const styles = { add: vi.fn(), remove: vi.fn() };
    const host = createModuleHost({
      target: { baseUrl: () => 'http://localhost:3001/', token: () => undefined },
      hidden: () => ['hidden'],
      styles,
      importBundle: async (url) => {
        urls.push(url);
        if (url.includes('/news/')) return { default: defineModule({ id: 'news', widgets: [widget('news.feed')] }) };
        return { default: { id: 'old', register: () => undefined } };
      },
    });
    await host.reload();
    expect(urls).toEqual(['http://localhost:3001/modules/news/bundle.js?v=1.0.0', 'http://localhost:3001/modules/old/bundle.js?v=1.0.0']);
    expect([...moduleWidgets().keys()]).toEqual(['news.feed']);
    expect(host.loaded()).toEqual(['news']);
    expect(host.errors()).toEqual({
      old: 'built with SDK 1 for the React client: rebuild it with @profitmaker/module-sdk 2',
      legacy: 'asks for terminal API ^1.0.0; this terminal has 2.0.0',
    });
    expect(styles.add).toHaveBeenCalledWith('news', 'http://localhost:3001/modules/news/style.css?v=1.0.0');
  });

  it('drops a module the user hid even when the list cannot be read, with its stylesheet', async () => {
    let fail = false;
    vi.stubGlobal('fetch', async () => {
      if (fail) throw new TypeError('offline');
      return new Response(JSON.stringify({ modules: [mod('news')] }), { headers: { 'content-type': 'application/json' } });
    });
    const hidden: string[] = [];
    const styles = { add: vi.fn(), remove: vi.fn() };
    const host = createModuleHost({
      target: { baseUrl: () => 'http://localhost:3001', token: () => undefined },
      hidden: () => hidden,
      styles,
      importBundle: async () => ({ default: defineModule({ id: 'news', widgets: [widget('news.feed')] }) }),
    });
    await host.reload();
    expect([...moduleWidgets().keys()]).toEqual(['news.feed']);
    fail = true;
    hidden.push('news');
    await host.reload();
    expect([...moduleWidgets().keys()]).toEqual([]);
    expect(styles.remove).toHaveBeenCalledWith('news');
  });

  it('checks what a bundle exports', () => {
    expect(bundleProblem('a', { sdk: 2, id: 'a', widgets: [widget('a.x'), null] })).toContain('widget 2');
    expect(bundleProblem('a', undefined)).toBe('the bundle has no default export');
    expect(bundleProblem('a', { sdk: 2, id: 'b', widgets: [] })).toBe('the bundle says it is "b", the manifest says "a"');
    expect(bundleProblem('a', { sdk: 2, id: 'a', widgets: [{ type: 'other.x', mount: () => undefined }] })).toContain('outside "a."');
    expect(bundleProblem('a', defineModule({ id: 'a', widgets: [widget('a.x')] }))).toBeNull();
    expect(() => defineModule({ id: 'a', widgets: [widget('b.x')] })).toThrow('must start with "a."');
  });
});
