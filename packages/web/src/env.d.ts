declare module 'virtual:pm-themes' {
  import type { CatalogTheme } from './appearance/catalog';
  export const THEMES: CatalogTheme[];
}
declare module 'virtual:pm-themes.css';

/** Root package version, set by vite.config.ts. */
declare const __PM_VERSION__: string;

interface ImportMetaEnv {
  /** Base URL of the Profitmaker server; default: this origin in production, localhost:3001 in dev. */
  readonly VITE_SERVER_URL?: string;
  /** Server API token for development; a token typed in the page wins. */
  readonly VITE_API_TOKEN?: string;
  /** Ecosystem sign-in service; default https://auth.marketmaker.cc. */
  readonly VITE_AUTH_URL?: string;
}
