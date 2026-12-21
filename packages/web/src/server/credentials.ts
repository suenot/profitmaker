import { API_TOKEN_KEY } from '../state/legacy';

/**
 * The server API token is a credential: it lives in localStorage under the
 * key the React client uses, never in IndexedDB. A token from the dev env is
 * the fallback. SSO sessions (3.21.0) come first once they exist. When the
 * storage refuses a write (blocked, full), a saved token lasts for this page.
 */
let pageToken: string | null | undefined;

export function apiToken(): string | undefined {
  if (pageToken !== undefined) return pageToken || import.meta.env.VITE_API_TOKEN || undefined;
  try {
    const saved = localStorage.getItem(API_TOKEN_KEY);
    if (saved) return saved;
  } catch {
    // storage blocked
  }
  return import.meta.env.VITE_API_TOKEN || undefined;
}

export function setApiToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(API_TOKEN_KEY, token);
    else localStorage.removeItem(API_TOKEN_KEY);
    pageToken = undefined;
  } catch {
    pageToken = token;
  }
}

/**
 * The page token of a local install (3.58.0): the only one that trades
 * there. It comes in the fragment of the owner's `profitmaker open` link,
 * never from an endpoint, and is kept in this origin's localStorage.
 */
const PAGE_TOKEN_KEY = 'pm-local-page-token';
let pageTokenMemory: string | null | undefined;

export function localPageToken(): string | undefined {
  if (pageTokenMemory !== undefined) return pageTokenMemory ?? undefined;
  try {
    return localStorage.getItem(PAGE_TOKEN_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function setLocalPageToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(PAGE_TOKEN_KEY, token);
    else localStorage.removeItem(PAGE_TOKEN_KEY);
    pageTokenMemory = undefined;
  } catch {
    pageTokenMemory = token;
  }
}
