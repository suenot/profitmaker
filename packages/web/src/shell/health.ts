import { createSignal, onCleanup } from 'solid-js';

/**
 * Polls the server's /health for the status-bar indicator: up or down, the
 * round trip of the last good probe and when the last probe finished.
 */
export type HealthStatus = 'checking' | 'online' | 'offline';

export interface Health {
  status: HealthStatus;
  latencyMs: number | null;
  /** Epoch ms of the last finished probe. */
  checkedAt: number | null;
}

export function createServerHealth(baseUrl: () => string, opts: { pollMs?: number; timeoutMs?: number; fetch?: typeof fetch } = {}) {
  const pollMs = opts.pollMs ?? 15_000;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const [health, setHealth] = createSignal<Health>({ status: 'checking', latencyMs: null, checkedAt: null });
  let alive = true;
  const check = async () => {
    const started = performance.now();
    try {
      const res = await doFetch(`${baseUrl().replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!alive) return;
      setHealth({ status: res.ok ? 'online' : 'offline', latencyMs: res.ok ? Math.round(performance.now() - started) : null, checkedAt: Date.now() });
    } catch {
      if (alive) setHealth({ status: 'offline', latencyMs: null, checkedAt: Date.now() });
    }
  };
  void check();
  const timer = setInterval(() => void check(), pollMs);
  onCleanup(() => {
    alive = false;
    clearInterval(timer);
  });
  return health;
}
