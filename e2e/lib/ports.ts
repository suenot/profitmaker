/**
 * Free loopback ports for the throwaway services of one run.
 */

const noop = { data() {} };

/** A free port on 127.0.0.1, as the OS hands it out. */
export function freePort(): number {
  const socket = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: noop });
  const { port } = socket;
  socket.stop(true);
  return port;
}

/** A free port whose next port is free too: the server puts Socket.IO on PORT+1. */
export function freePortPair(): number {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = freePort();
    if (port >= 65535) continue;
    let first: { stop(closeActiveConnections?: boolean): void } | null = null;
    try {
      first = Bun.listen({ hostname: '127.0.0.1', port, socket: noop });
      const second = Bun.listen({ hostname: '127.0.0.1', port: port + 1, socket: noop });
      second.stop(true);
      return port;
    } catch {
      // One of the two was taken in the meantime: try another pair.
    } finally {
      first?.stop(true);
    }
  }
  throw new Error('no two adjacent free ports on 127.0.0.1');
}
