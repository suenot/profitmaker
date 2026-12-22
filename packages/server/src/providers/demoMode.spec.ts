import { describe, it, expect } from 'vitest';
import { EXPECT_MODE_HEADER } from '@profitmaker/types/server-mode';
import { checkExpectedMode } from './demoMode';

const DEMO = { PROFITMAKER_DEMO: '1' };
const LIVE = {};
const page = (mode?: string) => new Headers(mode === undefined ? {} : { [EXPECT_MODE_HEADER]: mode });

describe('checkExpectedMode (#201)', () => {
  it('does not check a request that names no mode (CLI, MCP, scripts)', () => {
    expect(checkExpectedMode(page(), DEMO)).toBeNull();
    expect(checkExpectedMode(page(), LIVE)).toBeNull();
  });

  it('passes a page that loaded in the mode the server runs in', () => {
    expect(checkExpectedMode(page('demo'), DEMO)).toBeNull();
    expect(checkExpectedMode(page('live'), LIVE)).toBeNull();
    expect(checkExpectedMode(page(' Demo '), DEMO)).toBeNull();
  });

  it('refuses a page loaded in demo mode once the server runs live', () => {
    expect(checkExpectedMode(page('demo'), LIVE)).toEqual({
      code: 'CONFLICT',
      message: 'This page was loaded while the server ran in demo mode; it now runs live. Reload the page before trading.',
    });
  });

  it('refuses a page loaded live once the server runs in demo mode', () => {
    expect(checkExpectedMode(page('live'), DEMO)).toEqual({
      code: 'CONFLICT',
      message: 'This page was loaded while the server ran live; it now runs in demo mode. Reload the page before trading.',
    });
  });

  it('refuses a value that names no mode', () => {
    for (const value of ['', 'paper', 'true']) {
      expect(checkExpectedMode(page(value), DEMO)).toEqual({ code: 'BAD_REQUEST', message: 'X-Profitmaker-Expect-Mode must be demo or live' });
    }
  });
});
