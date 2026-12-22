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
});
