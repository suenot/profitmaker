import { describe, expect, it } from 'vitest';
import { longestWithoutSignInUs } from './standingGrants';

const DAY_US = 86_400_000_000;

describe('PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS', () => {
  it('is 90 days when unset, any whole number up to a year, and 0 for never', () => {
    expect(longestWithoutSignInUs({})).toBe(90 * DAY_US);
    expect(longestWithoutSignInUs({ PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS: ' 7 ' })).toBe(7 * DAY_US);
    expect(longestWithoutSignInUs({ PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS: '365' })).toBe(365 * DAY_US);
    expect(longestWithoutSignInUs({ PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS: '0' })).toBe(0);
  });

  it('stops on anything else instead of guessing', () => {
    for (const raw of ['366', '-1', '1.5', 'never', '30d']) expect(() => longestWithoutSignInUs({ PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS: raw })).toThrow(RangeError);
  });
});
