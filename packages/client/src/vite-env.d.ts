/// <reference types="vite/client" />

/** Theme presets from the themes catalog, written at build by vite/themesPlugin.ts. */
declare module 'virtual:pm-react-themes' {
  export const PRESETS: readonly {
    id: string;
    label: string;
    mode: 'dark' | 'light';
    widgets: { book: 'classic' | 'bars' | 'ladder'; tape: 'classic' | 'plain' | 'tinted'; rowHeight: number };
  }[];
}
