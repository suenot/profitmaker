import { z } from 'zod';

/**
 * Time in the contract: integer microseconds since the Unix epoch, UTC. The
 * brand keeps a millisecond number out of a field that expects microseconds:
 * build values with {@link usFromMs} or {@link asTsUs}, or parse them.
 */
export const tsUsSchema = z
  .number()
  .int()
  .nonnegative()
  .brand<'us'>()
  .meta({ id: 'TsUs', description: 'Time in integer microseconds since the Unix epoch (UTC).' });
export type TsUs = z.infer<typeof tsUsSchema>;

/**
 * How precisely the source measured a time. `ms`: the source gave whole
 * milliseconds, so the last three digits of `ts_us` are zero and carry no
 * information; a client shows such a value without inventing microseconds.
 */
export const tsPrecisionSchema = z
  .enum(['ms', 'us'])
  .meta({
    id: 'TsPrecision',
    description: 'How precisely the source measured the time: ms (whole milliseconds) or us.',
  });
export type TsPrecision = z.infer<typeof tsPrecisionSchema>;

export const US_PER_MS = 1_000;

/** A millisecond time (integer or not) as microseconds. */
export function usFromMs(ms: number): TsUs {
  return asTsUs(Math.round(ms * US_PER_MS));
}

/** A microsecond number as {@link TsUs}. Throws on a negative or non-integer value. */
export function asTsUs(us: number): TsUs {
  if (!Number.isSafeInteger(us) || us < 0) {
    throw new RangeError(`not a microsecond time: ${us}`);
  }
  return us as TsUs;
}

/** Microseconds back to whole milliseconds (rounded down). */
export function msFromUs(us: TsUs | number): number {
  return Math.floor(us / US_PER_MS);
}

/** The current time with millisecond precision, as microseconds. */
export function nowUs(): TsUs {
  return usFromMs(Date.now());
}
