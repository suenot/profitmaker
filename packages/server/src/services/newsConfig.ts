import { isDemoMode } from '../providers/demoMode';

/**
 * Where headlines come from (#312). The address and the token stay on the server:
 *
 *   NEWS_WAREHOUSE_URL    base address, e.g. http://news-warehouse:8799
 *   NEWS_WAREHOUSE_TOKEN  bearer token, when the warehouse asks for one
 *
 * Apart from the reader (news.ts), so GET /api/runtime can check it without
 * loading the providers.
 */
type Env = Record<string, string | undefined>;

export interface NewsWarehouse {
  base: string;
  token: string | null;
}

let warned: string | null = null;

/** The news warehouse of this server, or null. An address that cannot be used is reported once and counts as none. */
export function newsWarehouse(env: Env = process.env): NewsWarehouse | null {
  const raw = env.NEWS_WAREHOUSE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not http');
    return { base: `${url.origin}${url.pathname.replace(/\/+$/, '')}`, token: env.NEWS_WAREHOUSE_TOKEN?.trim() || null };
  } catch {
    // The value may carry a password in its address: name the setting, not what it holds.
    if (warned !== raw) console.warn('[news] NEWS_WAREHOUSE_URL is not an http(s) address: news is off');
    warned = raw;
    return null;
  }
}

export function hasNews(env: Env = process.env): boolean {
  return isDemoMode(env) || newsWarehouse(env) !== null;
}
