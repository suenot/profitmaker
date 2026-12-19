/**
 * The demo mode switch (#201). It lives apart from the provider registry, so
 * routes can check it without loading ccxt.
 */

type Env = Record<string, string | undefined>;

const DEMO_ON = new Set(['1', 'true', 'yes', 'on']);
const DEMO_OFF = new Set(['', '0', 'false', 'no', 'off']);

/**
 * `PROFITMAKER_DEMO=1` (or `true`, `yes`, `on`) runs the server on the invented
 * demo market with paper accounts only: ccxt is not registered, and the CORS
 * proxy and private exchange streams are off, so the built-in providers make no
 * request to a real exchange. Unset, empty, `0`, `false`, `no` or `off` run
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
