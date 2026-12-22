import { createSignal } from 'solid-js';
import { browserLocks, ifCookieFree, type Locks } from './lock';
import { renewalDueAt, sessionEnd, type Sessions, type SsoSession } from './sessions';
import type { Asked, Sso } from './sso';

/**
 * Keeps the sign-in of a terminal that stays open longer than its token.
 *
 * - From 80% of a token's life the page asks the auth service for a fresh one
 *   with the browser's cookie. It looks at the clock every half minute and
 *   when the tab is shown again, the computer wakes or the network is back.
 * - One tab asks for all: a Web Lock, and the last answer in localStorage. The
 *   other tabs get the new token through the storage event of the sessions.
 * - Only the identity the cookie belongs to can be renewed. The others end
 *   with their tokens, as does one that was signed out elsewhere.
 * - A failed try is quiet and repeated after 1, 2, 4 … 15 minutes. ended()
 *   turns true only once the token is over and asking did not help.
 */

export const RENEWAL_KEY = 'profitmaker.sso.renewal';
const LOOK_MS = 10_000;
const MINUTE = 60_000;
/** Asking again when the last answer did not help: the owner may have signed in on another page of the ecosystem. */
const NO_HELP_WAIT_MS = 60 * MINUTE;
const MAX_FAILURE_WAIT_MS = 15 * MINUTE;
/** The network came back: a failed try is repeated at once, but not more often than this. */
const ONLINE_GAP_MS = 5000;

/** The last answer that left a session to renew; none when all of them are fresh. */
interface LastAsk {
  at: number;
  asked: Asked;
  /** Failed tries in a row since the last answer, or since a session ended. */
  failures: number;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function readLast(storage: Storage | null): LastAsk | null {
  try {
    const v = JSON.parse(storage?.getItem(RENEWAL_KEY) ?? 'null') as Partial<LastAsk> | null;
    return v && num(v.at) && num(v.failures) && typeof v.asked === 'string' ? { at: v.at, asked: v.asked, failures: v.failures } : null;
  } catch {
    return null;
  }
}

const waitAfter = (l: LastAsk) => (l.asked === 'failed' ? Math.min(MAX_FAILURE_WAIT_MS, MINUTE * 2 ** Math.max(0, l.failures - 1)) : NO_HELP_WAIT_MS);

export type Renewal = ReturnType<typeof createRenewal>;

export function createRenewal(opts: { sso: Pick<Sso, 'renew'>; sessions: Sessions; storage: Storage | null; locks?: Locks | undefined; now?: () => number; lookMs?: number }) {
  const { sso, sessions, storage } = opts;
  const now = opts.now ?? Date.now;
  const locks = 'locks' in opts ? opts.locks : browserLocks();
  let last = readLast(storage);
  const [version, setVersion] = createSignal(0);
  let asking = false;

  const setLast = (next: LastAsk | null) => {
    last = next;
    setVersion((v) => v + 1);
  };
  const reload = () => {
    if (storage) setLast(readLast(storage));
  };
  const anyDue = () => sessions.state().sessions.some((s) => renewalDueAt(s) <= now());
  /** Whether a moment of some session came after the last ask. */
  const cameSince = (at: number, moment: (s: SsoSession) => number) =>
    sessions.state().sessions.some((s) => moment(s) > at && moment(s) <= now());
  const mayAsk = (online: boolean): boolean => {
    if (!anyDue()) return false;
    if (!last) return true;
    const passed = now() - last.at;
    if (passed < 0 || passed >= waitAfter(last)) return true;
    // Another session's turn has come, or one has ended: worth one more try, whatever the wait.
    if (cameSince(last.at, renewalDueAt) || cameSince(last.at, sessionEnd)) return true;
    return online && last.asked === 'failed' && passed >= ONLINE_GAP_MS;
  };
  const note = (asked: Asked) => {
    const before = last;
    let next: LastAsk | null = null;
    if (anyDue()) {
      const again = asked === 'failed' && before?.asked === 'failed' && !cameSince(before.at, sessionEnd);
      next = { at: now(), asked, failures: asked === 'failed' ? (again ? before.failures : 0) + 1 : 0 };
    }
    try {
      if (next) storage?.setItem(RENEWAL_KEY, JSON.stringify(next));
      else storage?.removeItem(RENEWAL_KEY);
    } catch {
      // a full or blocked storage: this tab still knows
    }
    setLast(next);
  };

  /** Looks at the clock; asks when it is time and no other tab does. */
  async function look(online = false): Promise<void> {
    sessions.tick();
    if (asking || !mayAsk(online)) return;
    asking = true;
    try {
      await ifCookieFree(locks, async () => {
        // Another tab may have asked just before this one got the lock.
        sessions.reload();
        reload();
        if (mayAsk(online)) note(await sso.renew());
      });
    } finally {
      asking = false;
    }
  }

  return {
    look,
    /** Starts once the page's first question to the auth service was answered. */
    start(first: Asked): () => void {
      note(first);
      const timer = setInterval(() => void look(), opts.lookMs ?? LOOK_MS);
      const onShow = () => {
        if (document.visibilityState === 'visible') void look();
      };
      const onOnline = () => void look(true);
      const onStorage = (e: StorageEvent) => {
        if (e.key === RENEWAL_KEY) reload();
      };
      document.addEventListener('visibilitychange', onShow);
      window.addEventListener('focus', onShow);
      window.addEventListener('pageshow', onShow);
      window.addEventListener('online', onOnline);
      window.addEventListener('storage', onStorage);
      return () => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', onShow);
        window.removeEventListener('focus', onShow);
        window.removeEventListener('pageshow', onShow);
        window.removeEventListener('online', onOnline);
        window.removeEventListener('storage', onStorage);
      };
    },
    /** The active sign-in is over and could not be renewed: the owner has to sign in again. */
    ended(): boolean {
      version();
      const s = sessions.active();
      if (!s || !last || !sessions.stale(s) || last.at < sessionEnd(s)) return false;
      return last.asked !== 'failed' || last.failures >= 2;
    },
  };
}
