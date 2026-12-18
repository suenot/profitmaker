import { describe, expect, expectTypeOf, it } from 'vitest';
import { TimestampUs, Trade, tradeJsonSchema } from '../contract/trade';

const valid = { id: 't1', ts_us: 1_766_000_000_000_001, ts_precision: 'us', side: 'buy', price: 1, amount: 1 };

describe('contract', () => {
  it('accepts integer microseconds and rejects fractions', () => {
    expect(Trade.safeParse(valid).success).toBe(true);
    expect(Trade.safeParse({ ...valid, ts_us: 1.5 }).success).toBe(false);
    expect(Trade.safeParse({ ...valid, ts_us: -1 }).success).toBe(false);
  });

  it('brands microseconds at the type level', () => {
    // @ts-expect-error a plain number is not a TimestampUs
    const plain: TimestampUs = 5;
    void plain;
    expectTypeOf(TimestampUs.parse(5)).toEqualTypeOf<TimestampUs>();
  });

  it('emits JSON Schema', () => {
    const schema = tradeJsonSchema() as { properties: Record<string, { type?: string }>; required: string[] };
    expect(schema.properties.ts_us?.type).toBe('integer');
    expect(schema.required).toContain('ts_us');
  });
});
