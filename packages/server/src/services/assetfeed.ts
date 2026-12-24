import { DEFAULT_SEED, demoMentions } from '@profitmaker/demo-exchange';
import { asTsUs, nowUs, type AssetFeedKey, type AssetFeedMentions, type AssetFeedPoint, type CommandArgs } from '@profitmaker/types/contract';
import { ContractError } from '../market/errors';
import { readDemoSettings } from '../providers';
import { isDemoMode } from '../providers/demoMode';
import { OWN_CONNECTION, outboundTimeout } from './outboundFetch';
import { userSecrets } from './userSecrets';

/**
 * Social mentions of a coin from AssetFeed (https://assetfeed.com), asked with
 * the user's own API key (#276). The key is given to this server once and stays
 * here: pages ask for the series, never for the key. An answer costs the user
 * two requests, so it is kept and shared by all their pages. Demo mode invents
 * the series and calls nobody.
 */

type Env = Record<string, string | undefined>;
type MentionsInput = CommandArgs<'assetfeed.mentions'>;
type Kind = 'mentions' | 'index';

const SECRET = 'assetfeed';
const CHART_URL = 'https://api.assetfeed.com/api/v2/get_chart_data';

/** The data is one point a day and may be a day or two behind, so an answer is good for hours. */
export const MENTIONS_CACHE_MS = 6 * 60 * 60_000;
/** An answer without its sentiment is worth another try sooner. */
export const PARTIAL_CACHE_MS = 60 * 60_000;
/** Even a request for a fresh answer takes one this young. */
export const FRESH_MIN_MS = 60_000;
const CACHE_MAX = 500;

/** The answer to the user when AssetFeed gives a status that is not a success. */
function refusal(status: number): ContractError {
  if (status === 401 || status === 403) return ContractError.of('FORBIDDEN', 'AssetFeed does not accept this API key. Check it, or get a new one at assetfeed.com.');
  if (status === 402 || status === 429) return ContractError.of('RATE_LIMITED', 'AssetFeed says the usage limit is reached. Try again later.');
  if (status === 404 || status === 422) return ContractError.of('NOT_FOUND', 'AssetFeed has no mention data for this coin.');
  return ContractError.of('UPSTREAM_UNAVAILABLE', `AssetFeed answered ${status}. Try again later.`);
}
/** A 403 that is about the window asked for, not about the key itself. */
async function isWindowRefusal(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  const body: unknown = await response.json().catch(() => null);
  return isRecord(body) && isRecord(body.error) && body.error.code === 'tier_restricted';
}
const unreachable = () => ContractError.of('UPSTREAM_UNAVAILABLE', 'AssetFeed is not reachable right now. Try again later.');
const late = () => ContractError.of('TIMEOUT', 'AssetFeed did not answer in time. Try again.');
const failure = (error: unknown) => (error instanceof Error && error.name === 'TimeoutError' ? late() : unreachable());

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The days of one `get_chart_data` answer; a day without a value stays, as null. Null: not an answer of that kind. */
export function readSeries(body: unknown): AssetFeedPoint[] | null {
  if (!isRecord(body) || body.success === false || !isRecord(body.data)) return null;
  const rows = Array.isArray(body.data.series) ? body.data.series : [];
  return rows.flatMap((row) => {
    const date = isRecord(row) && typeof row.date === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(row.date)?.[0] : undefined;
    if (!date) return [];
    const { value } = row as { value?: unknown };
    return [{ date, value: typeof value === 'number' && Number.isFinite(value) ? value : null }];
  });
}

async function ask(key: string, coin: string, kind: Kind, days: number): Promise<AssetFeedPoint[]> {
  const query = new URLSearchParams({ class: 'crypto', identifier: coin, kind, days: String(days) });
  let response: Response;
  try {
    response = await fetch(`${CHART_URL}?${query}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${key}` },
      redirect: 'error',
      signal: outboundTimeout(),
      ...OWN_CONNECTION,
    });
  } catch (error) {
    throw failure(error);
  }
  if (!response.ok) {
    if (await isWindowRefusal(response)) {
      throw ContractError.of('FORBIDDEN', `Your AssetFeed key does not cover ${days} days of history. Ask for 7 days.`);
    }
    void response.body?.cancel().catch(() => undefined);
    throw refusal(response.status);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw failure(error);
  }
  const series = readSeries(body);
  if (!series) throw ContractError.of('UPSTREAM_UNAVAILABLE', 'AssetFeed sent an answer this server cannot read. Try again later.');
  return series;
}

/** The mentions decide; without the sentiment the answer is still worth showing. */
async function readBoth(key: string, coin: string, days: MentionsInput['days']): Promise<AssetFeedMentions> {
  const [mentions, index] = await Promise.allSettled([ask(key, coin, 'mentions', days), ask(key, coin, 'index', days)]);
  if (mentions.status === 'rejected') throw mentions.reason;
  const noIndex = index.status === 'rejected' && index.reason instanceof ContractError && index.reason.body.code === 'NOT_FOUND';
  return { coin, days, ts_us: nowUs(), mentions: mentions.value, index: index.status === 'fulfilled' ? index.value : noIndex ? [] : null };
}

interface Entry {
  userId: string;
  at: number;
  ttl: number;
  value: Promise<AssetFeedMentions>;
}
const cache = new Map<string, Entry>();

export function clearMentionsCache(userId?: string): void {
  for (const [key, entry] of cache) if (userId === undefined || entry.userId === userId) cache.delete(key);
}

/** One pair of requests per user and question at a time, its answer kept. A failure is not kept. */
function cached(userId: string, question: string, fresh: boolean, read: () => Promise<AssetFeedMentions>): Promise<AssetFeedMentions> {
  const key = `${userId} ${question}`;
  const now = performance.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < (fresh ? Math.min(FRESH_MIN_MS, hit.ttl) : hit.ttl)) return hit.value;
  const entry: Entry = { userId, at: now, ttl: MENTIONS_CACHE_MS, value: read() };
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  entry.value.then(
    (answer) => {
      if (answer.index === null) entry.ttl = PARTIAL_CACHE_MS;
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  return entry.value;
}

export async function assetFeedMentions(userId: string, i: MentionsInput, env: Env = process.env): Promise<AssetFeedMentions> {
  const key = await userSecrets.get(userId, SECRET);
  if (!key) throw ContractError.of('CONFLICT', 'No AssetFeed API key is set. Add it in the AssetFeed Mentions widget.');
  const coin = i.coin.toUpperCase();
  if (isDemoMode(env)) return demoAnswer(coin, i.days, env);
  return cached(userId, `${coin} ${i.days}`, i.fresh, () => readBoth(key, coin, i.days));
}

function demoAnswer(coin: string, days: MentionsInput['days'], env: Env): AssetFeedMentions {
  const { seed = DEFAULT_SEED, clock } = readDemoSettings(env);
  const rows = demoMentions(seed, clock, { coin, days });
  return {
    coin,
    days,
    ts_us: asTsUs(clock.nowUs()),
    mentions: rows.map((d) => ({ date: d.date, value: d.mentions })),
    index: rows.map((d) => ({ date: d.date, value: d.index })),
  };
}

export async function assetFeedKey(userId: string): Promise<AssetFeedKey> {
  return { is_set: (await userSecrets.get(userId, SECRET)) !== null, kept_in: userSecrets.place() };
}

export async function setAssetFeedKey(userId: string, i: CommandArgs<'assetfeed.setKey'>): Promise<AssetFeedKey> {
  if (!i.if_none || (await userSecrets.get(userId, SECRET)) === null) {
    await userSecrets.set(userId, SECRET, i.api_key);
    clearMentionsCache(userId);
  }
  return { is_set: true, kept_in: userSecrets.place() };
}

export async function removeAssetFeedKey(userId: string): Promise<AssetFeedKey> {
  await userSecrets.delete(userId, SECRET);
  clearMentionsCache(userId);
  return { is_set: false, kept_in: userSecrets.place() };
}
