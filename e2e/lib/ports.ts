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
