import { cors } from '@elysiajs/cors';

/**
 * Browser origins allowed to call this server cross-origin (#91).
 *
 * One list serves both the REST API (PORT) and Socket.IO (PORT + 1), so a
 * browser origin that may open live data may also call the API, and nothing
 * else may. Requests without an Origin header (CLI, MCP, server-to-server) and
 * same-origin requests (the server also serves the built client) are not
 * affected: CORS only governs what a browser lets a foreign page read.
 */

/** Local dev origins: the Vite dev server and the server's own static build. */
export function devOrigins(port: number): string[] {
  return [
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ];
}

/** Parse ALLOWED_ORIGINS (comma-separated). Unset or empty means local dev origins only. */
export function browserOrigins(
  allowed: string | undefined,
  port: number,
): { origins: string[]; fromEnv: boolean } {
  const list = (allowed || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return list.length > 0 ? { origins: list, fromEnv: true } : { origins: devOrigins(port), fromEnv: false };
}

/**
 * CORS for the REST API. Auth is a Bearer token, never a cookie, so the
 * response does not allow credentials.
 */
export function apiCors(origins: string[]) {
  return cors({
    origin: origins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: false,
  });
}
