/** Runs before every test file: opens the server under test once and stops it at the end. */

import { afterAll, beforeAll } from 'bun:test';
import { openTarget, type Target } from './server';

let target: Target | null = null;

beforeAll(async () => {
  target = await openTarget();
  use(target);
}, 90_000);

afterAll(async () => {
  await target?.stop();
});

function use(t: Target) {
  (globalThis as { contractTarget?: Target }).contractTarget = t;
}
