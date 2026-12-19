import { EXPECT_MODE_HEADER, type ServerMode } from '@profitmaker/types';

/**
 * The mode (demo or live) each Profitmaker server ran in when this page first
 * read it (#201). Requests to that server carry it in the
 * X-Profitmaker-Expect-Mode header, and a server restarted in the other mode
 * refuses this page's trading requests until the page is reloaded.
 *
 * A server's mode is read once per page, from its first readable /health
 * answer: a later answer does not change it, because the page still shows what
 * it loaded. A server too old to report its mode is remembered as such, and the
 * page sends it no header. A read that fails is not remembered, so the next call
 * reads again. Market data, account calls and orders through the server
 * provider wait for this read, so what a page shows and what it sends belong to
 * the mode it read.
 */

const HEALTH_TIMEOUT_MS = 5_000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** What each server's /health reported: its mode, or null when it named none. */
const modes = new Map<string, ServerMode | null>();
const probes = new Map<string, Promise<ServerMode | null>>();

const keyOf = (baseUrl: string): string => baseUrl.replace(/\/+$/, '');

/** The mode the server ran in when this page read it; null while unread or when it reported none. */
export function expectedServerMode(baseUrl: string): ServerMode | null {
  return modes.get(keyOf(baseUrl)) ?? null;
}

/** Whether this page has read the server's /health, with a mode in it or not. */
export function serverModeKnown(baseUrl: string): boolean {
  return modes.has(keyOf(baseUrl));
}

/** The header that tells the server this page's mode; empty while the mode is unknown. */
export function expectModeHeaders(baseUrl: string): Record<string, string> {
  const mode = expectedServerMode(baseUrl);
  return mode ? { [EXPECT_MODE_HEADER]: mode } : {};
}

/**
 * Read a server's mode from its /health, once per server. A read that fails
 * (network error, timeout, an answer that is not 2xx, a body that is not JSON)
 * is forgotten, so the next call tries again. Never rejects: a failure resolves
 * null, and so does a server that reports no mode.
 */
export function learnServerMode(baseUrl: string, fetchImpl: FetchLike = fetch): Promise<ServerMode | null> {
  const key = keyOf(baseUrl);
  const known = probes.get(key);
  if (known) return known;
  const probe: Promise<ServerMode | null> = probeMode(key, fetchImpl).catch(() => {
    if (probes.get(key) === probe) probes.delete(key);
    return null;
  });
  probes.set(key, probe);
  return probe;
}

/** Read the mode of every server not read yet; a server whose last read failed is asked again. */
export function learnServerModes(baseUrls: Iterable<string>, fetchImpl: FetchLike = fetch): void {
  for (const baseUrl of baseUrls) void learnServerMode(baseUrl, fetchImpl);
}

/**
 * Read the server's mode if this page has not yet, and say whether it is known
 * now. The terminal opens only when it is, so the page never trades on its main
 * server without telling it the mode the page loaded in.
 */
export async function readServerMode(baseUrl: string, fetchImpl: FetchLike = fetch): Promise<boolean> {
  await learnServerMode(baseUrl, fetchImpl);
  return serverModeKnown(baseUrl);
}

async function probeMode(key: string, fetchImpl: FetchLike): Promise<ServerMode | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${key}/health`, { signal: controller.signal });
    if (!response.ok) throw new Error(`/health answered ${response.status}`);
    const body: unknown = await response.json();
    const demo = (body as { demo?: unknown } | null)?.demo;
    const mode: ServerMode | null = typeof demo === 'boolean' ? (demo ? 'demo' : 'live') : null;
    modes.set(key, mode);
    return mode;
  } finally {
    clearTimeout(timer);
  }
}

/** Forget every learned mode. For tests. */
export function forgetServerModes(): void {
  modes.clear();
  probes.clear();
}
