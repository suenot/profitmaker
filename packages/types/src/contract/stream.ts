import { z } from 'zod';
import { accountIdSchema, ordersSchema } from './account';
import { FOOTPRINT_TIMEFRAMES, footprintTimeframeSchema, instrumentSchema, TIMEFRAMES, timeframeSchema } from './common';
import { errorBodySchema } from './errors';
import { candlesSchema, footprintSchema, orderBookDeltaSchema, orderBookSchema, tickerSchema, tradesSchema } from './market';
import { transportSchema } from './providers';

/**
 * Messages of the WebSocket `/api/v2/stream`. Every message is one JSON
 * object with an `op`. A browser cannot set headers on a WebSocket, so the
 * client signs in with an `auth` message; public market data needs none, the
 * data of an exchange account does.
 */

export const STREAM_TYPES = ['ticker', 'orderbook', 'trades', 'candles'] as const;
export const streamTypeSchema = z.enum(STREAM_TYPES).meta({ id: 'StreamType' });
export type StreamType = z.infer<typeof streamTypeSchema>;

/** What a client can subscribe to: the types a provider streams, and what the server works out from them. */
export const CHANNEL_TYPES = [...STREAM_TYPES, 'footprint'] as const;
export const channelTypeSchema = z
  .enum(CHANNEL_TYPES)
  .meta({ id: 'ChannelType', description: 'Type of a stream channel. footprint (contract 1.19.0) is added up by the server from the trades.' });
export type ChannelType = z.infer<typeof channelTypeSchema>;

const isOneOf = (list: readonly string[], value: string | undefined): boolean => value !== undefined && list.includes(value);

export const streamChannelSchema = instrumentSchema
  .extend({
    type: channelTypeSchema,
    timeframe: z.union([timeframeSchema, footprintTimeframeSchema]).optional().describe('Required for candles and footprint, each with its own list.'),
    provider: z.string().min(1).optional().describe('Pin a provider; omitted: the server picks and fails over.'),
  })
  .refine((c) => c.type !== 'candles' || isOneOf(TIMEFRAMES, c.timeframe), {
    message: 'candles need a timeframe',
    path: ['timeframe'],
  })
  .refine((c) => c.type !== 'footprint' || isOneOf(FOOTPRINT_TIMEFRAMES, c.timeframe), {
    message: `footprint needs a timeframe: ${FOOTPRINT_TIMEFRAMES.join(', ')}`,
    path: ['timeframe'],
  })
  .meta({ id: 'StreamChannel' });
export type StreamChannel = z.infer<typeof streamChannelSchema>;

/**
 * Topic of a channel: `{provider}:{exchange}:{market}:{symbol}:{type}:{timeframe}`,
 * with `auto` for an unpinned provider and an empty timeframe when there is
 * none. Clients echo it back or build it here, never parse it.
 */
export function topicOf(channel: Pick<StreamChannel, 'exchange' | 'market' | 'symbol' | 'type' | 'timeframe' | 'provider'>): string {
  return [
    channel.provider ?? 'auto',
    channel.exchange,
    channel.market,
    channel.symbol,
    channel.type,
    channel.type === 'candles' || channel.type === 'footprint' ? (channel.timeframe ?? '') : '',
  ].join(':');
}

/**
 * The open orders of an exchange account. Not a market channel: it needs a
 * signed-in socket that may read the account, and no provider can be pinned.
 */
export const ordersChannelSchema = instrumentSchema
  .partial({ symbol: true })
  .extend({ type: z.literal('orders'), account_id: accountIdSchema })
  .meta({
    id: 'OrdersChannel',
    description:
      'The open orders of an exchange account (contract 1.28.0), of one symbol or of all. Some exchanges list orders of one symbol at a time: name it. NOT_SUPPORTED: the server or the exchange tells of no changes, so ask GET /account/orders from time to time.',
  });
export type OrdersChannel = z.infer<typeof ordersChannelSchema>;

/** Topic of an orders channel. Clients echo it back or build it here, never parse it. */
export function ordersTopicOf(channel: Omit<OrdersChannel, 'type'>): string {
  return ['account', channel.account_id, channel.exchange, channel.market, channel.symbol ?? '', 'orders'].join(':');
}

const topicSchema = z.string().min(1);
const requestIdSchema = z.string().min(1).max(128).describe('Chosen by the client, echoed in the answer.');

// --- client -> server -------------------------------------------------------

export const clientMessageSchema = z
  .discriminatedUnion('op', [
    z
      .object({ op: z.literal('auth'), token: z.string().min(1) })
      .describe(
        'Sign in. On a signed-in socket, a newer token of the same user replaces the old one and the topics stay (contract 1.18.0); a token that is not valid leaves the earlier sign-in as it was.',
      ),
    z.object({ op: z.literal('subscribe'), id: requestIdSchema, channel: z.discriminatedUnion('type', [streamChannelSchema, ordersChannelSchema]) }),
    z.object({ op: z.literal('unsubscribe'), topic: topicSchema }),
    z.object({ op: z.literal('resync'), topic: topicSchema }).describe('Ask for a fresh snapshot of an order book or a footprint after a seq gap.'),
    z.object({ op: z.literal('ping'), id: requestIdSchema.optional() }),
    z
      .object({
        op: z.literal('command'),
        id: requestIdSchema,
        name: z.string().min(1).describe('A command of the catalog, e.g. widgets.move.'),
        input: z.record(z.string(), z.unknown()).optional(),
      })
      .describe('Run a command over the stream; needs a signed-in socket. Same as POST /api/v2/commands/:name.'),
    z
      .object({
        op: z.literal('ui:result'),
        command_id: z.string().min(1),
        ok: z.boolean(),
        error: z.string().optional(),
        data: z.unknown().optional(),
      })
      .describe('Answer of the terminal page to a ui:command.'),
  ])
  .meta({ id: 'StreamClientMessage' });
export type StreamClientMessage = z.infer<typeof clientMessageSchema>;

// --- server -> client -------------------------------------------------------

export const stateChangedEventSchema = z
  .object({
    domain: z.enum(['dashboard', 'widget', 'group', 'settings', 'provider', 'conditional_order']),
    action: z.enum(['created', 'updated', 'deleted']),
    id: z.string(),
    data: z
      .unknown()
      .describe(
        'The item after the change, or as it was before a delete: a Dashboard, Widget or Group; { key, value } for a setting; { widget_id, settings } for widget settings; { id } for a provider; a ConditionalOrder.',
      ),
    origin: z.string().optional().describe('X-Client-Id of the writer, so it can skip its own echo.'),
    rev: z.number().int().positive().describe('Per-user revision; drop events older than the last one seen.'),
  })
  .meta({ id: 'StateChangedEvent' });
export type StateChangedEvent = z.infer<typeof stateChangedEventSchema>;

export const serverMessageSchema = z
  .discriminatedUnion('op', [
    z.object({
      op: z.literal('hello'),
      server_version: z.string(),
      contract_version: z.string(),
      connection_id: z.string().describe('Origin of the state:changed events this socket causes with commands.'),
    }),
    z.object({ op: z.literal('authenticated'), user_id: z.string() }),
    z.object({
      op: z.literal('subscribed'),
      id: requestIdSchema,
      topic: topicSchema,
      provider: z.string().describe('Provider serving the topic now.'),
      transport: transportSchema,
      interval_ms: z.number().int().positive().nullable().describe('Poll interval for pull, null for push.'),
    }),
    z.object({ op: z.literal('unsubscribed'), topic: topicSchema }),
    z.object({ op: z.literal('ticker'), topic: topicSchema, data: tickerSchema }),
    z.object({ op: z.literal('trades'), topic: topicSchema, data: tradesSchema.describe('Trades new since the previous message.') }),
    z.object({ op: z.literal('candles'), topic: topicSchema, data: candlesSchema.describe('New or changed candles.') }),
    z.object({
      op: z.literal('book_snapshot'),
      topic: topicSchema,
      seq: z.number().int().nonnegative(),
      data: orderBookSchema,
    }),
    z.object({ op: z.literal('book_delta'), topic: topicSchema, data: orderBookDeltaSchema }),
    z
      .object({
        op: z.literal('footprint'),
        topic: topicSchema,
        seq: z.number().int().nonnegative(),
        snapshot: z.boolean().describe('true: replaces everything received before. false: the bars and levels that changed.'),
        data: footprintSchema,
      })
      .describe(
        'Bars of a footprint topic. Amounts are totals, not differences: put a changed level in place of the old one. seq grows by 1 per update; a gap means resync.',
      ),
    z
      .object({
        op: z.literal('orders'),
        topic: topicSchema,
        snapshot: z.boolean().describe('true: every open order, in place of all received before. false: the orders that changed.'),
        data: ordersSchema,
      })
      .describe(
        'Open orders of an account. Every order comes whole, by symbol and id. One that has ended comes a last time with its final status, or is missing in the next snapshot.',
      ),
    z
      .object({
        op: z.literal('status'),
        topic: topicSchema,
        state: z.enum(['live', 'retrying']),
        provider: z.string().nullable(),
        retry_in_ms: z.number().int().nonnegative().optional(),
        error: errorBodySchema.optional(),
      })
      .describe('A topic went live again, or failed and will retry (possibly on another provider).'),
    z
      .object({
        op: z.literal('error'),
        id: requestIdSchema.optional(),
        topic: topicSchema.optional(),
        error: errorBodySchema,
        fatal: z.boolean().describe('The subscription is gone; subscribe again to retry.'),
      })
      .describe('A refused message or a stream that stopped for good.'),
    z.object({ op: z.literal('pong'), id: requestIdSchema.optional() }),
    z
      .object({
        op: z.literal('command:result'),
        id: requestIdSchema,
        ok: z.boolean(),
        result: z.unknown().optional().describe('The command output, when ok.'),
        error: errorBodySchema.optional().describe('Why it failed, when not ok.'),
      })
      .describe('Answer to a command message.'),
    z.object({ op: z.literal('state:changed'), event: stateChangedEventSchema }),
    z.object({
      op: z.literal('ui:command'),
      command_id: z.string(),
      type: z.string().describe('UI action, e.g. add_widget, set_active_dashboard.'),
      payload: z.unknown(),
    }),
  ])
  .meta({ id: 'StreamServerMessage' });
export type StreamServerMessage = z.infer<typeof serverMessageSchema>;
