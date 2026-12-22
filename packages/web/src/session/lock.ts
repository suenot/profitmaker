/**
 * The auth service keeps one sign-in cookie per browser, and every tab of the
 * terminal shares it. A Web Lock lets one tab at a time renew or revoke it: a
 * renewal still on its way must not set the cookie again after a sign-out.
 * Without Web Locks (a page over plain HTTP) the work runs as it is.
 */

const COOKIE_LOCK = 'profitmaker.sso.cookie';
/** A sign-out does not wait longer than this for another tab. */
const WAIT_MS = 3000;

export type Locks = Pick<LockManager, 'request'>;

export const browserLocks = (): Locks | undefined => (typeof navigator === 'undefined' ? undefined : navigator.locks);

/** Runs the work if no other tab holds the cookie; otherwise that tab does it, and this one skips it. */
export async function ifCookieFree(locks: Locks | undefined, work: () => Promise<void>): Promise<void> {
  if (!locks) return work();
  await locks.request(COOKIE_LOCK, { ifAvailable: true }, async (lock) => {
    if (lock) await work();
  });
}

/** Runs the work once the other tabs are done with the cookie, or after a short wait all the same. */
export async function afterCookie(locks: Locks | undefined, work: () => Promise<void>): Promise<void> {
  if (!locks) return work();
  const patience = new AbortController();
  const timer = setTimeout(() => patience.abort(), WAIT_MS);
  let started = false;
  try {
    await locks.request(COOKIE_LOCK, { signal: patience.signal }, async () => {
      started = true;
      clearTimeout(timer);
      await work();
    });
  } catch (err) {
    if (started) throw err;
    await work();
  } finally {
    clearTimeout(timer);
  }
}
