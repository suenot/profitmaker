import { describe, expect, it } from 'vitest';
import { UnsecuredJWT } from 'jose';
import { HeldSignIns } from './heldSignIns';

const NOW = Date.UTC(2026, 11, 22, 10);
const HOUR = 3_600_000;
const jwt = (sub: string, untilMs: number) => new UnsecuredJWT({}).setSubject(sub).setExpirationTime(Math.floor(untilMs / 1000)).encode();

function store() {
  let now = NOW;
  return { held: new HeldSignIns(() => now), at: (ms: number) => (now = ms) };
}

describe('HeldSignIns', () => {
  it('keeps a token only for a user with work that needs it, and forgets it with the last piece', () => {
    const { held } = store();
    const t = jwt('u1', NOW + HOUR);
    held.offer('u1', t);
    expect(held.token('u1')).toBeUndefined();

    const first = held.hold('u1');
    const second = held.hold('u1');
    held.offer('u1', t);
    expect(held.token('u1')).toBe(t);
    expect(held.untilMs('u1')).toBe(NOW + HOUR);
    first();
    first(); // Letting go twice counts once.
    expect(held.token('u1')).toBe(t);
    second();
    expect(held.token('u1')).toBeUndefined();
    expect(held.size()).toBe(0);
  });

  it('moves on to a newer sign-in and never back to an older one', () => {
    const { held } = store();
    held.hold('u1');
    const old = jwt('u1', NOW + HOUR);
    const fresh = jwt('u1', NOW + 24 * HOUR);
    held.offer('u1', old);
    held.offer('u1', fresh);
    held.offer('u1', old);
    expect(held.token('u1')).toBe(fresh);
  });

  it('gives no token that has ended, and still says when it did', () => {
    const { held, at } = store();
    held.hold('u1');
    held.offer('u1', jwt('u1', NOW + HOUR));
    at(NOW + HOUR);
    expect(held.token('u1')).toBeUndefined();
    expect(held.untilMs('u1')).toBe(NOW + HOUR);
  });

  it("takes neither another user's token, nor an ended or broken one", () => {
    const { held } = store();
    held.hold('u1');
    held.offer('u1', jwt('u2', NOW + HOUR));
    held.offer('u1', jwt('u1', NOW - 1000));
    held.offer('u1', 'not-a-token');
    expect(held.token('u1')).toBeUndefined();
    expect(held.untilMs('u1')).toBeNull();
  });

  it('drops a refused token, so that the next one replaces it even when it ends sooner', () => {
    const { held } = store();
    held.hold('u1');
    const refused = jwt('u1', NOW + 24 * HOUR);
    const next = jwt('u1', NOW + HOUR);
    held.offer('u1', refused);
    held.drop('u1', 'some other token');
    expect(held.token('u1')).toBe(refused);
    held.drop('u1', refused);
    held.offer('u1', next);
    expect(held.token('u1')).toBe(next);
  });
});
