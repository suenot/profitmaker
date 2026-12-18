import { Loading } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Toaster } from 'solid-sonner';
import { version } from '../package.json';

export function Shell(props: { children?: JSX.Element }) {
  return (
    <div class="relative h-screen overflow-hidden bg-terminal-bg text-zinc-100">
      <header class="absolute inset-x-0 top-0 z-[20000] flex h-12 items-center gap-4 border-b border-terminal-border bg-terminal-bg px-4 text-sm">
        <span class="font-semibold text-terminal-accent">Solid 2 spike</span>
        <nav class="flex gap-3 [&_a[aria-current]]:text-terminal-accent">
          <a href="/">Terminal</a>
          <a href="/ui">UI kit</a>
          <a href="/about">About</a>
        </nav>
        <span class="ml-auto text-xs text-zinc-500" data-testid="version">
          v{version}
        </span>
      </header>
      <Loading fallback={<p class="p-16 text-sm text-zinc-400">Loading…</p>}>{props.children}</Loading>
      <Toaster theme="dark" position="bottom-right" />
    </div>
  );
}
