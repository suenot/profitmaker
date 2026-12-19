import { API_TOKEN_KEY } from '../state/legacy';

/**
 * The server API token is a credential: it lives in localStorage under the
 * key the React client uses, never in IndexedDB. A token from the dev env is
 * the fallback. SSO sessions (3.21.0) come first once they exist.
 */
export function apiToken(): string | undefined {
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
  } catch {
    // storage blocked: the token lasts for this page only
  }
}
