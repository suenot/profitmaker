import type { ConditionalRow, Repositories } from '../db/repositories';
import { grantStanding, needsSsoSignIn, revokeStanding } from '../keys/registry';
import { KeyError, type KeyOwner } from '../keys/types';
import { ContractError } from '../market/errors';
import { keysNeedSignIn } from './authAccounts';

/**
 * Conditional orders that outlive their owner's sign-in (contract 1.24.0).
 *
 * Where the key service gives keys only on the owner's sign-in, an order waits
 * only as long as that lasts. The owner may let one order work longer: the
 * server then asks the key service, on the sign-in of that moment, for a
 * standing grant. It opens the trade keys of that order's account to this
 * server alone, until a time, and is revoked as soon as the order ends. The
 * owner picks the time for each order; the operator sets the longest one, and
 * the key service may cut it further.
 */

const DAY_US = 86_400_000_000;
const DEFAULT_DAYS = 90;
const MOST_DAYS = 365;

/** The longest time an order may work without its owner's sign-in, in µs; 0: not at all. Throws on a malformed setting. */
export function longestWithoutSignInUs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS?.trim();
  if (!raw) return DEFAULT_DAYS * DAY_US;
  if (!/^\d{1,3}$/.test(raw) || Number(raw) > MOST_DAYS) throw new RangeError(`PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS: expected whole days from 0 to ${MOST_DAYS}, got ${JSON.stringify(raw)}`);
  return Number(raw) * DAY_US;
}

/**
 * The grant for an order on this account that is to work without its owner's
 * sign-in for `forUs` from now. Null when that was not asked for, or when the
 * keys of this account need no sign-in. A refusal throws: an order must not
 * look as if it worked longer than it can.
 */
export async function grantForOrder(owner: KeyOwner, accountId: string, forUs: number | undefined): Promise<{ id: string; untilUs: number } | null> {
  if (forUs === undefined || owner.kind !== 'sso' || !needsSsoSignIn(accountId) || !keysNeedSignIn()) return null;
  const longest = longestWithoutSignInUs();
  if (longest === 0) throw ContractError.of('NOT_SUPPORTED', 'On this server an order works only while its owner is signed in. Leave out without_sign_in_us.');
  if (forUs > longest) throw ContractError.of('BAD_REQUEST', `without_sign_in_us: at most ${longest} on this server (${longest / DAY_US} days)`);
  try {
    return await grantStanding(owner, accountId, forUs);
  } catch (error) {
    if (error instanceof KeyError) throw ContractError.of(error.code, error.message);
    throw error;
  }
}

type Grants = Pick<Repositories['conditional'], 'forgetGrant' | 'listSpentGrants'>;
type Granted = Pick<ConditionalRow, 'id' | 'accountId' | 'grantId'>;

/** Revokes the grant of an order that has ended. Never throws: one that could not be revoked stays in the row for the sweep. */
export async function endGrant(repos: Grants, row: Granted): Promise<void> {
  if (!row.grantId) return;
  try {
    await revokeStanding(row.accountId, row.grantId);
    await repos.forgetGrant(row.id);
  } catch (error) {
    console.warn(`conditional ${row.id}: its permission to work without a sign-in is not revoked yet: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`);
  }
}

/** Revokes what earlier tries left behind: the key service was away, or the server went down in between. */
export async function sweepGrants(repos: Grants, nowUs: number = Date.now() * 1000): Promise<void> {
  for (const row of await repos.listSpentGrants(nowUs)) await endGrant(repos, row);
}
