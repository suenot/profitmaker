import { KeyError, type ExchangeKeys, type NewKeyAccount } from './types';

/** What the sources that keep keys themselves (keychain, database, settings) agree on. */

/** A ccxt exchange id. */
const EXCHANGE_ID = /^[a-z0-9][a-z0-9_.-]{1,39}$/;

export function exchangeId(value: string): string {
  const id = value.trim().toLowerCase();
  if (!EXCHANGE_ID.test(id)) throw new KeyError('BAD_REQUEST', 'unknown exchange id');
  return id;
}

export const labelOf = (label: string | null | undefined): string | null => (label?.trim() ? label.trim().slice(0, 64) : null);

/** A key pair as typed: trimmed, both halves present. */
export function keyPair(input: Pick<NewKeyAccount, 'apiKey' | 'secret' | 'password'>): ExchangeKeys {
  const apiKey = input.apiKey.trim();
  const secret = input.secret.trim();
  if (!apiKey || !secret) throw new KeyError('BAD_REQUEST', 'an API key and a secret are needed');
  const password = input.password?.trim();
  return { apiKey, secret, ...(password ? { password } : {}) };
}

export const writeKeys = (keys: ExchangeKeys): string => JSON.stringify(keys);

/** Kept keys back from their text; null when it is not what writeKeys wrote. */
export function readKeys(raw: string): ExchangeKeys | null {
  try {
    const p = JSON.parse(raw) as Partial<ExchangeKeys> | null;
    if (typeof p?.apiKey !== 'string' || typeof p.secret !== 'string') return null;
    return { apiKey: p.apiKey, secret: p.secret, ...(typeof p.password === 'string' && p.password ? { password: p.password } : {}) };
  } catch {
    return null;
  }
}
