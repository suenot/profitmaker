import { ownerKey, type KeyAccess, type KeyErrorCode, type KeyOwner } from './types';
import { KEY_TTL_MS } from './keyCache';

/** One use of an account's keys, or (keys.grant) leave to use them later with no sign-in: who, which account, for what. Never key material, nor an error's text. */
export interface KeyUse {
  event: 'keys.resolve' | 'keys.grant';
  source: string;
  account_id: string;
  want: KeyAccess;
  /** The owner as ownerKey spells it. */
  caller: string;
  /** An agent session read them for its owner. */
  agent?: true;
  /** On a standing grant, with no sign-in of the owner. */
  standing?: true;
  ok: boolean;
  code?: KeyErrorCode;
  ts_us: number;
}

/** Past this many remembered reads, the ones older than a minute are dropped. */
const MANY = 500;

/**
 * The audit trail of key use, one JSON line each in the server's log. Every use
 * for trading is written; reads of one account by one caller, which an open
 * terminal makes every few seconds, at most once a minute for each outcome.
 */
export function createKeyAudit(write: (line: KeyUse) => void = (line) => console.info(JSON.stringify(line)), now: () => number = Date.now) {
  const reads = new Map<string, number>();
  return (owner: KeyOwner, source: string, accountId: string, want: KeyAccess, refused?: KeyErrorCode, event: KeyUse['event'] = 'keys.resolve'): void => {
    const at = now();
    const agent = owner.kind === 'local' && owner.agent === true;
    const caller = ownerKey(owner);
    if (want === 'read') {
      if (reads.size > MANY) for (const [k, until] of reads) if (until <= at) reads.delete(k);
      const key = `${caller}|${agent}|${accountId}|${refused ?? 'ok'}`;
      if ((reads.get(key) ?? 0) > at) return;
      reads.set(key, at + KEY_TTL_MS);
    }
    write({
      event,
      source,
      account_id: accountId,
      want,
      caller,
      ...(agent ? { agent } : {}),
      ...(owner.kind === 'sso' && owner.grantId ? { standing: true } : {}),
      ok: refused === undefined,
      ...(refused ? { code: refused } : {}),
      ts_us: at * 1000,
    });
  };
}
export type KeyAudit = ReturnType<typeof createKeyAudit>;
