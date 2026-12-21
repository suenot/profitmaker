/**
 * Requests this server sends to its own routes in-process (commands/internal.ts).
 * They carry the caller's credentials, and a caller limited to commands (an
 * agent token) may still reach a route through the command it is allowed to
 * run. A WeakSet, not a header or a host name: nothing from outside can claim it.
 */
const internal = new WeakSet<Request>();

export function markInternal(request: Request): Request {
  internal.add(request);
  return request;
}

export const isInternalRequest = (request: Request): boolean => internal.has(request);
