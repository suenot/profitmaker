/**
 * One bound for every outbound HTTP call the server makes to a peer it does
 * not control (auth.marketmaker.cc, the npm registry). Without it a peer that
 * accepts the connection and never answers pins the request, or the timer
 * loop that waits on it, forever (#98). A timeout rejects the fetch like an
 * unreachable peer does, so callers need no new error branch.
 */
export const OUTBOUND_TIMEOUT_MS = 10_000;

export function outboundTimeout(ms: number = OUTBOUND_TIMEOUT_MS): AbortSignal {
  return AbortSignal.timeout(ms);
}
