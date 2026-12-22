import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentHost } from '@profitmaker/types/contract';

/**
 * Commands that take or remove a secret of the user (#276): the terminal page
 * runs them, signed in with its own token or, on a self-hosted server, with the
 * API token. An agent session does not, whatever its access.
 */

const HOST: AgentHost = { url: 'http://127.0.0.1:8772', key: 'h'.repeat(43), version: '0.0.0', started_ts_us: 1_780_000_000_000_000 as AgentHost['started_ts_us'] };

vi.mock('../services/bootstrapUser', () => ({ getBootstrapUser: async () => ({ id: 'owner-1', email: 'owner@local', name: null }) }));
vi.mock('../services/auth', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/auth')>()), validateSession: async () => null }));
vi.mock('../services/apiToken', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/apiToken')>()),
  matchesApiToken: (t: string) => t === 'api-token',
}));
vi.mock('../services/agentHost', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/agentHost')>()), readAgentHost: () => HOST }));

const { COMMANDS, isCommandName } = await import('@profitmaker/types/contract');
const { runCommand } = await import('./routes');
const { initPageToken } = await import('../local');
const { setKeychainStoreForTests } = await import('../keys/registry');
const { createAgentToken } = await import('../services/agentTokens');

const PAGE = 'p'.repeat(64);
const KEY = 'af-test-key-0001';
const items = new Map<string, string>();
let agent = '';

beforeAll(() => {
  initPageToken({ PROFITMAKER_PAGE_TOKEN: PAGE }, true);
  setKeychainStoreForTests({ get: async (n) => items.get(n) ?? null, set: async (n, v) => void items.set(n, v), delete: async (n) => items.delete(n) });
  agent = createAgentToken(HOST, { access: 'write', accounts: true, ttl_s: 600 }).token;
});
beforeEach(() => items.clear());

const run = async (name: string, input: unknown, token: string) => {
  const answer = await runCommand(name, input, new Request('http://127.0.0.1:8771/api/v2/commands/x', { headers: { authorization: `Bearer ${token}` } }));
  return answer.value;
};

describe('page-only commands', () => {
  it('are the ones that take or remove a secret', () => {
    expect(Object.entries(COMMANDS).flatMap(([name, spec]) => (spec.pageOnly ? [name] : []))).toEqual(['assetfeed.setKey', 'assetfeed.removeKey']);
    expect(isCommandName('assetfeed.setKey')).toBe(true);
  });

  it('are refused to an agent that may write, and nothing changes', async () => {
    await expect(run('assetfeed.setKey', { api_key: KEY }, agent)).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    expect(items.size).toBe(0);
    await run('assetfeed.setKey', { api_key: KEY }, PAGE);
    await expect(run('assetfeed.removeKey', {}, agent)).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    expect(await run('assetfeed.key', {}, agent)).toEqual({ is_set: true, kept_in: 'keychain' });
  });

  it('run for the page and for the API token; no answer carries the key', async () => {
    for (const token of [PAGE, 'api-token']) {
      expect(await run('assetfeed.setKey', { api_key: KEY }, token)).toEqual({ is_set: true, kept_in: 'keychain' });
      expect([...items.values()]).toEqual([KEY]);
      expect(JSON.stringify(await run('assetfeed.key', {}, token))).not.toContain(KEY);
      expect(await run('assetfeed.removeKey', {}, token)).toEqual({ is_set: false, kept_in: 'keychain' });
      expect(items.size).toBe(0);
    }
  });

  it('says what is wrong with a key without repeating it', async () => {
    const wrong = 'my secret key';
    const error = await run('assetfeed.setKey', { api_key: wrong }, PAGE).then(
      () => null,
      (e: { body: { code: string; message: string } }) => e.body,
    );
    expect(error).toMatchObject({ code: 'BAD_REQUEST' });
    expect(error?.message).toContain('no spaces');
    expect(JSON.stringify(error)).not.toContain(wrong);
  });
});
