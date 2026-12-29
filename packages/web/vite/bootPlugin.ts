import type { Plugin } from 'vite';

/**
 * Makes the first paint wait for less: the entry stylesheet goes into the HTML
 * itself, and a build that names its API server (the hosted terminal) opens the
 * connections to it and to the sign-in service before the scripts run. A build
 * without VITE_SERVER_URL (a local install) gets no preconnect: it must not
 * reach out to another host on its own.
 */
export function bootPlugin(): Plugin {
  let env: Record<string, string> = {};
  return {
    name: 'pm-boot',
    apply: 'build',
    // The env the app itself is built with: Vite resolves it from the configured envDir.
    configResolved: (config) => {
      env = config.env;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        const inlined = html.replace(/<link rel="stylesheet" crossorigin href="\/([^"]+\.css)">/g, (link, file: string) => {
          const asset = bundle?.[file];
          if (asset?.type !== 'asset') return link;
          // A chunk that loads later asks for this file by name and adds a link to it unless the page
          // has one: a second copy, after the styles that loaded in between. The disabled link is that
          // one, and a browser does not fetch it.
          return `<style>${String(asset.source).replace(/<\/style/gi, '<\\/style')}</style>\n    <link rel="stylesheet" href="/${file}" disabled>`;
        });
        const server = env.VITE_SERVER_URL;
        if (!server) return inlined;
        const tags = [
          // The session check sends the cookie, the API calls do not: two kinds of connection.
          { href: env.VITE_AUTH_URL || 'https://auth.marketmaker.cc', crossorigin: 'use-credentials' },
          { href: server, crossorigin: 'anonymous' },
        ]
          // A relative address is this same origin, whose connection is already open.
          .filter((t) => /^https?:\/\//i.test(t.href))
          .map((t) => ({ tag: 'link', attrs: { rel: 'preconnect', href: new URL(t.href).origin, crossorigin: t.crossorigin }, injectTo: 'head-prepend' as const }));
        return { html: inlined, tags };
      },
    },
  };
}
