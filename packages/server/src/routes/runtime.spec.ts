import { describe, expect, it } from 'vitest';
import { runtimeInfoSchema } from '@profitmaker/types/contract';
import { readRuntimeMode, runtimeInfo } from './runtime';

describe('GET /api/runtime', () => {
  it('defaults to selfhost and reads PROFITMAKER_MODE in any case', () => {
    expect(readRuntimeMode({})).toBe('selfhost');
    expect(readRuntimeMode({ PROFITMAKER_MODE: ' Cloud ' })).toBe('cloud');
    expect(() => readRuntimeMode({ PROFITMAKER_MODE: 'clod' })).toThrow(/PROFITMAKER_MODE/);
  });

  it('answers in the contract with the release and contract versions', () => {
    const info = runtimeInfo({ PROFITMAKER_MODE: 'local', PROFITMAKER_DEMO: '1' });
    expect(runtimeInfoSchema.safeParse(info).success).toBe(true);
    expect(info).toMatchObject({ mode: 'local', demo: true, contract: { major: 1 }, features: { sso: false, stream_v2: true, agent_dock: false, news: true } });
    expect(runtimeInfo({}).features.news).toBe(false);
    expect(runtimeInfo({ NEWS_WAREHOUSE_URL: 'http://news:8799' }).features.news).toBe(true);
  });

  it('has signals with a control panel and a sign-in to ask it with, and in demo mode', () => {
    const panel = { CONTROL_PANEL_URL: 'https://panel.test' };
    expect(runtimeInfo({}).features.signals).toBe(false);
    expect(runtimeInfo(panel).features.signals).toBe(true);
    expect(runtimeInfo({ PROFITMAKER_MODE: 'local', ...panel }).features.signals).toBe(false);
    expect(runtimeInfo({ PROFITMAKER_MODE: 'local', PROFITMAKER_DEMO: '1' }).features.signals).toBe(true);
  });

  it('offers a sign-in with email on an own server only, and sign-up where it is allowed', () => {
    const open = { ALLOW_REGISTRATION: 'true' };
    expect(runtimeInfo({}).features).toMatchObject({ email_sign_in: true, email_sign_up: false });
    expect(runtimeInfo(open).features).toMatchObject({ email_sign_in: true, email_sign_up: true });
    for (const mode of ['cloud', 'local']) expect(runtimeInfo({ PROFITMAKER_MODE: mode, ...open }).features).toMatchObject({ email_sign_in: false, email_sign_up: false });
  });

  it('says when orders the server keeps end with the sign-in: keys on a sign-in only, and not on the own machine', () => {
    const keys = { EXCHANGE_KEYS_URL: 'https://keys.test' };
    expect(runtimeInfo({ PROFITMAKER_MODE: 'cloud' }).features.conditional_needs_sign_in).toBe(false);
    expect(runtimeInfo({ PROFITMAKER_MODE: 'cloud' }).features.conditional_steps).toBe(true);
    expect(runtimeInfo({ PROFITMAKER_MODE: 'cloud', ...keys }).features.conditional_needs_sign_in).toBe(true);
    expect(runtimeInfo({ PROFITMAKER_MODE: 'local', ...keys }).features.conditional_needs_sign_in).toBe(false);
  });

  it('says how long such an order may outlive the sign-in, only where it needs one', () => {
    const keys = { PROFITMAKER_MODE: 'cloud', EXCHANGE_KEYS_URL: 'https://keys.test' };
    expect(runtimeInfo({ PROFITMAKER_MODE: 'cloud' }).limits).toBeUndefined();
    expect(runtimeInfo(keys).limits).toEqual({ conditional_without_sign_in_us: 90 * 86_400_000_000 });
    expect(runtimeInfo({ ...keys, PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS: '0' }).limits).toEqual({ conditional_without_sign_in_us: 0 });
  });
});
