import { decodeJwt } from 'jose';

/**
 * Sign-ins the server keeps for work it does with no request in hand: a
 * conditional order that fires while the terminal is closed, a private stream
 * that reconnects after the token it was opened with was replaced. The key
 * service gives exchange keys only against the user's own session token.
 *
 * A token is kept only for a user with such work (hold), in memory only: never
 * written to the database, a log or an error text. Each newer sign-in that
 * passes through replaces it, and it goes when the last piece of work ends.
 * After a restart there is none until the user opens the terminal again.
 */

/** A token this close to its end is not worth sending. */
const MARGIN_MS = 5_000;

interface Held {
  holds: number;
  token: string | null;
  untilMs: number;
}

export class HeldSignIns {
  private readonly users = new Map<string, Held>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Keep this user's sign-in from now on; call the returned function once the work is over. */
  hold(ssoUserId: string): () => void {
    const held = this.users.get(ssoUserId) ?? { holds: 0, token: null, untilMs: 0 };
    held.holds += 1;
    this.users.set(ssoUserId, held);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      held.holds -= 1;
      if (held.holds === 0) this.users.delete(ssoUserId);
    };
  }

  /** A verified token of this user went through. Kept if the user is held and it lasts longer than the kept one. */
  offer(ssoUserId: string, token: string): void {
    const held = this.users.get(ssoUserId);
    if (!held || held.token === token) return;
    let claims: { sub?: string; exp?: number };
    try {
      claims = decodeJwt(token);
    } catch {
      return;
    }
    if (claims.sub !== ssoUserId || typeof claims.exp !== 'number') return;
    const untilMs = claims.exp * 1000;
    if (untilMs <= held.untilMs || untilMs <= this.now()) return;
    held.token = token;
    held.untilMs = untilMs;
  }

  /** The kept token while it is good for a call, else undefined. */
  token(ssoUserId: string): string | undefined {
    const held = this.users.get(ssoUserId);
    return held?.token && held.untilMs > this.now() + MARGIN_MS ? held.token : undefined;
  }

  /** When the kept sign-in ends (ms); null when none is kept. */
  untilMs(ssoUserId: string): number | null {
    const held = this.users.get(ssoUserId);
    return held?.token ? held.untilMs : null;
  }

  /** The key service refused this token: the next one replaces it, however long it lasts. */
  drop(ssoUserId: string, token: string): void {
    const held = this.users.get(ssoUserId);
    if (!held || held.token !== token) return;
    held.token = null;
    held.untilMs = 0;
  }

  /** Users with work that needs their sign-in (tests, diagnostics). */
  size(): number {
    return this.users.size;
  }
}

export const heldSignIns = new HeldSignIns();
