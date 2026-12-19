/**
 * A proxy that lets nothing through. The browser and the server are pointed at
 * it, so a request meant for the internet reaches this socket instead, is
 * answered 403 and is logged by its first line (CONNECT host:port, or the
 * absolute URL). Requests to 127.0.0.1 and localhost bypass it.
 */

export interface BlockingProxy {
  port: number;
  /** First request lines seen, in arrival order. */
  seen: string[];
  stop(): void;
}

const REFUSAL = 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';

export function startBlockingProxy(): BlockingProxy {
  const seen: string[] = [];
  const server = Bun.listen<{ logged: boolean }>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open(socket) {
        socket.data = { logged: false };
      },
      data(socket, chunk) {
        if (!socket.data.logged) {
          socket.data.logged = true;
          const line = Buffer.from(chunk).toString('latin1').split('\r\n', 1)[0] ?? '';
          seen.push(line.slice(0, 300));
        }
        socket.end(REFUSAL);
      },
    },
  });
  return { port: server.port, seen, stop: () => server.stop(true) };
}
