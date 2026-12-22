import { createHash } from 'node:crypto';
import { z } from 'zod';
import { asTsUs, type TsUs } from '@profitmaker/types/contract';

/**
 * Stream's wire format v1: JSON envelopes on NATS subjects
 * `md.v1.<venue>.<market>.<symbol>.<kind>`, book snapshots on request at
 * `mdsnap.v1.<venue>.<market>.<symbol>`, missed trades at `mdreplay.v1...`.
 * Prices, sizes, sequence numbers and clocks travel as decimal strings.
 */

/** One instrument as Stream names it: the venue's own symbol, not the unified one. */
export interface Channel {
  venue: string;
  market: string;
  symbol: string;
}

export type WireKind = 'trade' | 'book' | 'status';

const path = (c: Channel) => `${c.venue}.${c.market}.${c.symbol}`;
export const channelSubject = (c: Channel, kind: WireKind): string => `md.v1.${path(c)}.${kind}`;
export const snapshotSubject = (c: Channel): string => `mdsnap.v1.${path(c)}`;
export const replaySubject = (c: Channel): string => `mdreplay.v1.${path(c)}.trade`;

/** The broker lets a customer receive replies only under this prefix, made from their key. */
export function inboxPrefix(token: string): string {
  return `_INBOX.${createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
}

const decimal = z
  .string()
  .max(64)
  .regex(/^\d+(\.\d+)?$/)
  .transform(Number);
const count = z
  .string()
  .regex(/^\d{1,16}$/)
  .transform(Number)
  .refine(Number.isSafeInteger);
const clock = count.transform((us) => asTsUs(us));
const levels = z.array(z.tuple([decimal, decimal]));

const envelope = {
  v: z.literal(1),
  venue: z.string(),
  market: z.string(),
  symbol: z.string(),
  epoch: z.string().min(1).max(128),
  seq: count.refine((n) => n > 0),
  observed_at_us: clock,
  exchange_ts_us: clock.optional(),
};

const messageSchema = z.discriminatedUnion('kind', [
  z.object({
    ...envelope,
    kind: z.literal('trade'),
    data: z.object({ trade_id: z.string().min(1), price: decimal, qty: decimal, side: z.enum(['buy', 'sell', 'unknown']) }),
  }),
  z.object({
    ...envelope,
    kind: z.literal('book'),
    data: z.object({ update: z.enum(['snapshot', 'delta']), bids: levels, asks: levels }),
  }),
  z.object({
    ...envelope,
    kind: z.literal('status'),
    data: z.object({ state: z.string() }),
  }),
]);

type Decoded = z.output<typeof messageSchema>;
/** A decoded message; `ts_us` is the exchange's time, or the edge's clock when the exchange gave none. */
export type WireMessage<K extends WireKind = WireKind> = Extract<Decoded, { kind: K }> & { ts_us: TsUs };

/**
 * A message of the channel, or null when it is outside the format or belongs
 * to another channel (the envelope names its channel, so a mix-up shows).
 */
export function decode<K extends WireKind>(bytes: Uint8Array, channel: Channel, kind: K): WireMessage<K> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  const parsed = messageSchema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data;
  if (m.kind !== kind || m.venue !== channel.venue || m.market !== channel.market || m.symbol !== channel.symbol) return null;
  return { ...m, ts_us: m.exchange_ts_us ?? m.observed_at_us } as WireMessage<K>;
}

/** Exchanges date events to the millisecond; the edge's own clock counts microseconds. */
export const precisionOf = (times: readonly number[]): 'ms' | 'us' => (times.every((t) => t % 1000 === 0) ? 'ms' : 'us');

/**
 * Order of one subject. An edge numbers its messages from 1 in every run
 * (`epoch`), so a jump or another epoch means messages were missed.
 */
export class Sequencer {
  private at: { epoch: string; seq: number } | null = null;

  /** Take the message's place in the order: the next one, one already seen, or one after a gap. */
  accept(epoch: string, seq: number): 'next' | 'seen' | 'gap' {
    const at = this.at;
    if (at !== null && at.epoch === epoch && seq <= at.seq) return 'seen';
    this.at = { epoch, seq };
    return at === null || (at.epoch === epoch && seq === at.seq + 1) ? 'next' : 'gap';
  }
}
