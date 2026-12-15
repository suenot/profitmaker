import { describe, it, expect } from 'vitest';
import { addSubscriber, removeSubscriber } from './subscribers';

describe('subscriber identity (#71)', () => {
  it('counts a repeat subscribe by the same id once', () => {
    const sub = { subscriberCount: 1, subscribers: ['a'] };
    expect(addSubscriber(sub, 'a')).toBe(false);
    expect(sub.subscriberCount).toBe(1);
    expect(addSubscriber(sub, 'b')).toBe(true);
    expect(sub).toEqual({ subscriberCount: 2, subscribers: ['a', 'b'] });
  });

  it('ignores an unsubscribe from an id that does not hold the subscription', () => {
    const sub = { subscriberCount: 1, subscribers: ['a'] };
    expect(removeSubscriber(sub, 'b')).toBe(false);
    expect(sub.subscriberCount).toBe(1);
    expect(removeSubscriber(sub, 'a')).toBe(true);
    expect(sub).toEqual({ subscriberCount: 0, subscribers: [] });
    expect(removeSubscriber(sub, 'a')).toBe(false);
  });

  it('falls back to the counter for an entry without ids', () => {
    const sub: { subscriberCount: number; subscribers?: string[] } = { subscriberCount: 2 };
    expect(removeSubscriber(sub, 'x')).toBe(true);
    expect(sub.subscriberCount).toBe(1);
  });
});
