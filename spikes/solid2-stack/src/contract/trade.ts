import { z } from 'zod';

/** Integer microseconds since the Unix epoch. The brand keeps plain numbers (and ms) out. */
export const TimestampUs = z.number().int().nonnegative().brand<'us'>();
export type TimestampUs = z.infer<typeof TimestampUs>;

/** How precisely the source measured the time: whole ms or µs. */
export const TsPrecision = z.enum(['ms', 'us']);
export type TsPrecision = z.infer<typeof TsPrecision>;

export const Trade = z.object({
  id: z.string(),
  ts_us: TimestampUs,
  ts_precision: TsPrecision,
  side: z.enum(['buy', 'sell']),
  price: z.number().positive(),
  amount: z.number().positive(),
});
export type Trade = z.infer<typeof Trade>;

export const tradeJsonSchema = () => z.toJSONSchema(Trade);
