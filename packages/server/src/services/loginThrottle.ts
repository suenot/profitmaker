/**
 * In-memory brute-force guard for POST /api/auth/login.
 *
 * Two failure counters, each over a fixed window:
 *  - per email: 10 failures in 15 min lock that email for 15 min. The client
 *    cannot spoof it, so it stops a distributed guess at one account.
 *  - per client IP: 30 failures in 15 min lock that IP for 15 min, so one
 *    source cannot spray passwords across many accounts.
 * An attempt counts as failed from its start until its password proves right.
 * Checking a password takes a while: counted afterwards, attempts sent at the
 * same time would all pass before the first one counts.
 * Unknown emails count exactly like known ones, so a lock does not reveal
 * whether an account exists. A successful login clears its email counter.
 * State lives in this process (one API container) and resets on restart,
 * which is acceptable for a throttle.
 */

export interface ThrottlePolicy {
  maxFailures: number;
  windowMs: number;
  lockMs: number;
}

export const EMAIL_POLICY: ThrottlePolicy = { maxFailures: 10, windowMs: 15 * 60_000, lockMs: 15 * 60_000 };
export const IP_POLICY: ThrottlePolicy = { maxFailures: 30, windowMs: 15 * 60_000, lockMs: 15 * 60_000 };
const MAX_ENTRIES = 10_000;

interface Entry {
  failures: number;
  windowStart: number;
  lockedUntil: number; // 0 = not locked
}

export class FailureLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly policy: ThrottlePolicy,
    private readonly maxEntries: number = MAX_ENTRIES,
  ) {}

  private stale(e: Entry, now: number): boolean {
    return e.lockedUntil ? e.lockedUntil <= now : now - e.windowStart >= this.policy.windowMs;
  }

  /** Milliseconds left on a lock for this key; 0 when it may try. */
  lockedFor(key: string, now: number = Date.now()): number {
    const e = this.entries.get(key);
    if (!e) return 0;
    if (e.lockedUntil > now) return e.lockedUntil - now;
    if (this.stale(e, now)) this.entries.delete(key);
    return 0;
  }

  recordFailure(key: string, now: number = Date.now()): void {
    let e = this.entries.get(key);
    if (!e || this.stale(e, now)) {
      this.entries.delete(key);
      if (this.entries.size >= this.maxEntries) this.sweep(now);
      while (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
      e = { failures: 0, windowStart: now, lockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.failures++;
    if (e.failures >= this.policy.maxFailures) e.lockedUntil = now + this.policy.lockMs;
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  /** Take one failure back, with the lock it caused. */
  forgive(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    e.failures--;
    if (e.failures < this.policy.maxFailures) e.lockedUntil = 0;
    if (e.failures <= 0) this.entries.delete(key);
  }

  /** Drop expired windows and finished locks; returns how many were removed. */
  sweep(now: number = Date.now()): number {
    let removed = 0;
    for (const [key, e] of this.entries) {
      if (this.stale(e, now)) {
        this.entries.delete(key);
        removed++;
      }
    }
    return removed;
  }

  get size(): number {
    return this.entries.size;
  }
}

const byEmail = new FailureLimiter(EMAIL_POLICY);
const byIp = new FailureLimiter(IP_POLICY);

/**
 * Start a login attempt: milliseconds to wait before another one, or 0 = go ahead.
 * A started attempt counts as failed until recordLoginSuccess.
 */
export function startLoginAttempt(email: string, ip: string, now: number = Date.now()): number {
  const wait = Math.max(byEmail.lockedFor(email, now), byIp.lockedFor(ip, now));
  if (wait === 0) {
    byEmail.recordFailure(email, now);
    byIp.recordFailure(ip, now);
  }
  return wait;
}

export function recordLoginSuccess(email: string, ip: string): void {
  byEmail.reset(email);
  byIp.forgive(ip);
}

export function sweepLoginThrottle(now: number = Date.now()): void {
  byEmail.sweep(now);
  byIp.sweep(now);
}

/** Test hook: forget every counter. */
export function resetLoginThrottle(): void {
  sweepLoginThrottle(Number.MAX_SAFE_INTEGER);
}

const PRIVATE_PEER =
  /^(?:::ffff:)?(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)|^(?:::1|f[cd][0-9a-f]{2}:|fe80:)/i;

/**
 * The address to throttle by. A public peer address is the client itself and
 * wins over any header, so a client that reaches the server directly cannot
 * dodge the limit with a forged X-Real-IP. A private or loopback peer is our own
 * reverse proxy (Traefik on the Docker network in prod), so its X-Real-IP /
 * X-Forwarded-For carries the real client.
 */
export function clientIp(request: Request, peer: string | null | undefined): string {
  if (peer && !PRIVATE_PEER.test(peer)) return peer;
  const real = request.headers.get('x-real-ip')?.trim();
  if (real) return real;
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  return peer || 'unknown';
}
