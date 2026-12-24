import { DEFAULT_SEED, demoSignals } from '@profitmaker/demo-exchange';
import { asTsUs, signalStateSchema, signalVerdictSchema, type CommandArgs, type Signal, type SignalList } from '@profitmaker/types/contract';
import { z } from 'zod';
import { ContractError } from '../market/errors';
import { getSsoContextFromRequest } from '../middleware/requireUser';
import { readDemoSettings } from '../providers';
import { isDemoMode } from '../providers/demoMode';
import { OWN_CONNECTION, outboundTimeout } from './outboundFetch';
import { controlPanel } from './signalsConfig';

/**
 * Trading signals from the control panel (#314), read through its HTTP API
 * (contract control-panel/signals/1) and never from its database. The request
 * carries the sign-in token of the user who asks, and an answer is kept for
 * that user alone. Demo mode serves invented signals and calls nobody.
 */

type Env = Record<string, string | undefined>;
type ListInput = CommandArgs<'signals.list'>;

/** The rules move once a day; this only joins the widgets and charts of one page into one request. */
export const SIGNALS_CACHE_MS = 60_000;
const SIGNALS_CACHE_MAX = 200;
const TITLE_MAX = 200;
const DETAIL_MAX = 600;

const SCHEMA = 'control-panel/signals/1';
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.number().int().positive();
const upstreamEvent = z.object({ session: day, closed_us: time, state: z.enum(['confirmed', 'invalidated']), detail: z.string().nullish() });
/** How the rule did on real history. A verdict this server does not know counts as no word about it, never as a pass. */
const upstreamTest = z
  .object({ verdict: signalVerdictSchema, trades: z.number().int().nonnegative(), net_bp: z.number().nullish(), moved_bp: z.number().nullish() })
  .nullish()
  .catch(null);
const upstreamSignal = z.object({
  strategy_id: z.string().min(1).max(80),
  title: z.string(),
  symbol: z.string().min(1).max(40),
  interval: z.string().min(1).max(20),
  reasons: z.array(z.string()).catch([]),
  session: day.nullish(),
  closed_us: time.nullish(),
  state: signalStateSchema.nullish(),
  since: day.nullish(),
  detail: z.string().nullish(),
  events: z.array(z.unknown()).catch([]),
  evidence: upstreamTest,
});
const upstreamList = z.object({ schema: z.literal(SCHEMA), from: day, validated_on: z.string().min(1), signals: z.array(z.unknown()) });

const bounded = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
/** One line of third-party text, without control characters. */
const line = (raw: string, max: number) => bounded(raw.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim(), max);
/** Third-party text that keeps its lines; null when nothing is left. */
const lines = (raw: string | null | undefined): string | null => {
  const text = (raw ?? '')
    .split(/\r\n|\r|\n/)
    .map((l) => line(l, DETAIL_MAX))
    .filter((l) => l !== '')
    .join('\n');
  return text ? bounded(text, DETAIL_MAX) : null;
};

/** One rule in the contract, or null for a row no reader could use. */
export function toSignal(raw: unknown): Signal | null {
  const parsed = upstreamSignal.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  const title = line(r.title, TITLE_MAX);
  if (!title) return null;
  return {
    id: r.strategy_id,
    title,
    symbol: r.symbol,
    interval: r.interval,
    state: r.state ?? null,
    reasons: r.reasons.map((x) => line(x, TITLE_MAX)).filter((x) => x !== ''),
    session: r.session ?? null,
    ts_us: r.closed_us ? asTsUs(r.closed_us) : null,
    since: r.since ?? null,
    detail: lines(r.detail),
    events: r.events.flatMap((e) => {
      const event = upstreamEvent.safeParse(e);
      if (!event.success) return [];
      const { session, closed_us, state, detail } = event.data;
      return [{ session, ts_us: asTsUs(closed_us), state, detail: lines(detail) }];
    }),
    ...(r.evidence && { test: { verdict: r.evidence.verdict, trades: r.evidence.trades, net_bp: r.evidence.net_bp ?? null, chance_bp: r.evidence.moved_bp ?? null } }),
  };
}

const unreadable = () => ContractError.of('UPSTREAM_UNAVAILABLE', 'The signals service sent an answer this server cannot read.');

async function ask(url: string, bearer: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json', authorization: `Bearer ${bearer}` },
      redirect: 'error',
      signal: outboundTimeout(),
      ...OWN_CONNECTION,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw ContractError.of('TIMEOUT', 'The signals service did not answer in time. Try again.');
    throw ContractError.of('UPSTREAM_UNAVAILABLE', 'The signals service cannot be reached.');
  }
  if (response.status === 401) throw ContractError.of('UNAUTHORIZED', 'Your sign-in has ended. Sign in again to see signals.');
  if (response.status === 403) throw ContractError.of('FORBIDDEN', 'Your account has no access to signals.');
  if (response.status === 400) throw ContractError.of('BAD_REQUEST', 'The signals service refused the request. Check the symbol and the days.');
  if (response.status === 429) throw ContractError.of('RATE_LIMITED', 'Too many signal requests. Try again later.');
  if (!response.ok) throw ContractError.of('UPSTREAM_UNAVAILABLE', `The signals service answered ${response.status}.`);
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw ContractError.of('TIMEOUT', 'The signals service did not answer in time. Try again.');
    throw unreadable();
  }
}

interface Entry {
  at: number;
  value: Promise<SignalList>;
}
const cache = new Map<string, Entry>();

export function clearSignalsCache(): void {
  cache.clear();
}

/** One request per user and question at a time, its answer kept for {@link SIGNALS_CACHE_MS}. A failure is not kept. */
function cached(key: string, read: () => Promise<SignalList>): Promise<SignalList> {
  const now = performance.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < SIGNALS_CACHE_MS) return hit.value;
  const value = read();
  cache.delete(key);
  const entry: Entry = { at: now, value };
  cache.set(key, entry);
  while (cache.size > SIGNALS_CACHE_MAX) cache.delete(cache.keys().next().value!);
  value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return value;
}

/** Rules and where they stand, as the signed-in user may see them. */
export async function listSignals(request: Request, i: ListInput, env: Env = process.env): Promise<SignalList> {
  if (isDemoMode(env)) return demoList(i, env);
  const base = controlPanel(env);
  if (!base) throw ContractError.of('NOT_SUPPORTED', 'This server has no signals. Set CONTROL_PANEL_URL on the server to connect them.');
  const user = await getSsoContextFromRequest(request);
  if (!user) throw ContractError.of('UNAUTHORIZED', 'Sign in to see signals.');
  const q = new URLSearchParams({ days: String(i.days) });
  if (i.symbol) q.set('symbol', i.symbol.toUpperCase());
  const url = `${base}/api/v1/signals?${q}`;
  return cached(`${user.ssoUserId} ${url}`, async () => {
    const list = upstreamList.safeParse(await ask(url, user.bearer));
    if (!list.success) throw unreadable();
    return { signals: list.data.signals.map(toSignal).filter((s) => s !== null), from: list.data.from, validated_on: list.data.validated_on };
  });
}

function demoList(i: ListInput, env: Env): SignalList {
  const { seed = DEFAULT_SEED, clock } = readDemoSettings(env);
  return {
    signals: demoSignals(seed, clock, i).map(({ closedUs, events, test, ...s }) => ({
      ...s,
      test: { verdict: test.verdict, trades: test.trades, net_bp: test.netBp, chance_bp: test.chanceBp },
      interval: '1D',
      ts_us: closedUs === null ? null : asTsUs(closedUs),
      events: events.map((e) => ({ session: e.session, ts_us: asTsUs(e.closedUs), state: e.state, detail: e.detail })),
    })),
    from: new Date(clock.nowUs() / 1000 - i.days * 86_400_000).toISOString().slice(0, 10),
    validated_on: 'synthetic',
  };
}
