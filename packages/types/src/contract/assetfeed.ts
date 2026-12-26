import { z } from 'zod';
import { tsUsSchema } from './time';

/** Windows, in days, the mentions of a coin can be asked for. */
export const ASSETFEED_DAYS = [7, 14, 30, 90] as const;
export type AssetFeedDays = (typeof ASSETFEED_DAYS)[number];

export const assetFeedPointSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Day, YYYY-MM-DD'),
    value: z.number().nullable().describe('Null: AssetFeed has no value for the day'),
  })
  .meta({ id: 'AssetFeedPoint', description: 'One day of an AssetFeed series' });
export type AssetFeedPoint = z.infer<typeof assetFeedPointSchema>;

export const assetFeedMentionsSchema = z
  .object({
    coin: z.string(),
    days: z.literal(ASSETFEED_DAYS),
    ts_us: tsUsSchema.describe('When the server read the series from AssetFeed'),
    mentions: z.array(assetFeedPointSchema).describe('Social mentions a day, oldest first'),
    index: z.array(assetFeedPointSchema).nullable().describe('Sentiment index a day, 0 to 100, oldest first; null when it could not be read'),
    index_problem: z.string().optional().describe('Why the sentiment index could not be read, when `index` is null. Since contract 1.30.0.'),
  })
  .meta({ id: 'AssetFeedMentions', description: 'Social mentions and sentiment of one coin, from AssetFeed' });
export type AssetFeedMentions = z.infer<typeof assetFeedMentionsSchema>;

/** Never the key itself, nor a part of it. */
export const assetFeedKeySchema = z
  .object({
    is_set: z.boolean(),
    kept_in: z
      .enum(['keychain', 'database', 'memory'])
      .describe('Where this server keeps the key: the keychain of the computer, its database (encrypted), or its memory until it restarts'),
  })
  .meta({ id: 'AssetFeedKey', description: 'Whether the user has an AssetFeed API key on this server; the key itself is never answered' });
export type AssetFeedKey = z.infer<typeof assetFeedKeySchema>;
