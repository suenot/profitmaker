import { EXPECT_MODE_HEADER, type ServerMode } from '@profitmaker/types';

/**
 * The mode (demo or live) each Profitmaker server ran in when this page loaded
 * (#201). Requests to that server carry it in the X-Profitmaker-Expect-Mode
 * header, and a server restarted in the other mode refuses this page's trading
 * requests until the page is reloaded.
 *
 * A server's mode is learned once per page, from its first /health answer: a
 * later answer does not change it, because the page still shows what it
 * loaded. A server too old to report its mode stays unknown, and the page sends
 * it no header.
 */

const HEALTH_TIMEOUT_MS = 5_000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const modes = new Map<string, ServerMode>();
const probes = new Map<string, Promise<ServerMode | null>>();

const keyOf = (baseUrl: string): string => baseUrl.replace(/\/+$/, '');

/** The mode the server ran in when this page loaded, or null while unknown. */
export function expectedServerMode(baseUrl: string): ServerMode | null {
  return modes.get(keyOf(baseUrl)) ?? null;
}

/** The header that tells the server this page's mode; empty while the mode is unknown. */
export function expectModeHeaders(baseUrl: string): Record<string, string> {
  const mode = expectedServerMode(baseUrl);
  return mode ? { [EXPECT_MODE_HEADER]: mode } : {};
}

/**
 * Learn a server's mode from its /health, once per server. A probe that fails
 * (network error, timeout, an answer that is not 2xx) is forgotten, so the next
 * call tries again. Never rejects: a failure resolves null.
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

async function probeMode(key: string, fetchImpl: FetchLike): Promise<ServerMode | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${key}/health`, { signal: controller.signal });
    if (!response.ok) throw new Error(`/health answered ${response.status}`);
    const body: unknown = await Promise.resolve()
      .then(() => response.json())
      .catch(() => null);
    const demo = (body as { demo?: unknown } | null)?.demo;
    if (typeof demo !== 'boolean') return null;
    const mode: ServerMode = demo ? 'demo' : 'live';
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
