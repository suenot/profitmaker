/**
 * Demo or live: the mode a Profitmaker server runs in (#201).
 *
 * A terminal page learns the mode from `GET /health` (`demo: true | false`)
 * when it loads and sends it with its requests in the
 * `X-Profitmaker-Expect-Mode` header. After a restart in the other mode the
 * server refuses that page's trading requests (orders, cancels, leverage
 * changes, transfers) with 409 until the page is reloaded. Requests without
 * the header (CLI, MCP, scripts, a page that could not read the mode) are not
 * checked.
 */
export const EXPECT_MODE_HEADER = 'X-Profitmaker-Expect-Mode';

export const SERVER_MODES = ['demo', 'live'] as const;

export type ServerMode = (typeof SERVER_MODES)[number];

/** A header value as a server mode (trimmed, any case), or null when it names none. */
export function parseServerMode(value: string): ServerMode | null {
  const mode = value.trim().toLowerCase();
  return (SERVER_MODES as readonly string[]).includes(mode) ? (mode as ServerMode) : null;
}
