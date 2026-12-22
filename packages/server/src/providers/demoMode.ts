/**
 * The demo mode switch (#201). It lives apart from the provider registry, so
 * the command runner can check it without loading ccxt.
 */

import { EXPECT_MODE_HEADER, parseServerMode, type ServerMode } from '@profitmaker/types/server-mode';
import type { ErrorCode } from '@profitmaker/types/contract';

type Env = Record<string, string | undefined>;

const DEMO_ON = new Set(['1', 'true', 'yes', 'on']);
const DEMO_OFF = new Set(['', '0', 'false', 'no', 'off']);

/**
 * `PROFITMAKER_DEMO=1` (or `true`, `yes`, `on`) runs the server on the invented
 * demo market with paper accounts only: ccxt is not registered, so the built-in
 * providers make no request to a real exchange. Unset, empty, `0`, `false`, `no` or `off` run
 * it live. Any other value throws, so a typo cannot leave a server running live
 * by mistake.
 */
export function isDemoMode(env: Env = process.env): boolean {
  const raw = env.PROFITMAKER_DEMO;
  const value = (raw ?? '').trim().toLowerCase();
  if (DEMO_ON.has(value)) return true;
  if (DEMO_OFF.has(value)) return false;
  throw new RangeError(`PROFITMAKER_DEMO: expected 1/true/yes/on or 0/false/no/off, got ${JSON.stringify(raw)}`);
}

/** A trade command refused because its page loaded in the other mode. */
export interface ModeRefusal {
  code: Extract<ErrorCode, 'BAD_REQUEST' | 'CONFLICT'>;
  message: string;
}

const MODE_WORDS: Record<ServerMode, string> = { demo: 'in demo mode', live: 'live' };

/**
 * Check the mode a terminal page loaded in (the `X-Profitmaker-Expect-Mode`
 * header) against the mode the server runs in now (#201). After a restart in
 * the other mode an open page could otherwise send a real order it meant as
 * paper, or a paper order it meant as real. A request without the header
 * (CLI, MCP, scripts) is not checked.
 */
export function checkExpectedMode(headers: Headers, env: Env = process.env): ModeRefusal | null {
  const header = headers.get(EXPECT_MODE_HEADER);
  if (header === null) return null;
  const expected = parseServerMode(header);
  if (!expected) return { code: 'BAD_REQUEST', message: `${EXPECT_MODE_HEADER} must be demo or live` };
  const actual: ServerMode = isDemoMode(env) ? 'demo' : 'live';
  if (expected === actual) return null;
  return {
    code: 'CONFLICT',
    message: `This page was loaded while the server ran ${MODE_WORDS[expected]}; it now runs ${MODE_WORDS[actual]}. Reload the page before trading.`,
  };
}
