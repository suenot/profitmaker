/** Adding, changing and sharing exchange accounts. The keys go in and never come out. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { COMMANDS } from '@profitmaker/types/contract';
import { refused, run, sendCommand } from '../src/client';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

const MASTER_KEY = '5f'.repeat(32);
const NOWHERE = '00000000-0000-4000-8000-00000000dead';
const KEYS = { api_key: 'contract-key-0001', secret: 'contract-secret-0001' };

let on: Target;
/** One account of the source, whatever it is called there. */
const add = (source: string, label: string, more: object = {}) =>
  run('alice', 'accounts.create', { source, exchange: 'kraken', label, ...KEYS, ...more }, { on });
const listed = async (id: string, caller: 'alice' | 'bob' = 'alice') =>
  (await run(caller, 'accounts.list', {}, { on })).accounts.find((account) => account.id === id);

describe.skipIf(!STARTS_SERVER)('exchange accounts', () => {
  beforeAll(async () => {
    on = await openTarget('selfhost', { env: { KEYS_MASTER_KEY: MASTER_KEY } });
  });
  afterAll(() => on?.stop());

  it('are kept in the sources of the server', async () => {
    const { sources } = await run('alice', 'accounts.sources', {}, { on });
    expect(sources.map(({ id, writable, shareable }) => [id, writable, shareable ?? false])).toEqual([
      ['auth', true, true],
      ['db', true, false],
    ]);
  });

  it('are out of reach of an access token', async () => {
    expect(await run('api', 'accounts.sources', {}, { on })).toEqual({ sources: [] });
    await refused('api', 'accounts.create', { source: 'db', exchange: 'kraken', ...KEYS }, 'FORBIDDEN', { on });
    await refused('nobody', 'accounts.sources', {}, 'UNAUTHORIZED', { on });
  });

  it.each(['auth', 'db'])('are added, changed and removed in %s', async (source) => {
    const made = await add(source, 'Main', { password: 'contract-pass', read_only: true });
    expect(made).toMatchObject({ exchange: 'kraken', label: 'Main', read_only: true, shared: false });
    expect(await listed(made.id)).toMatchObject({ label: 'Main', read_only: true });
    expect(await listed(made.id, 'bob')).toBeUndefined();

    const change = (input: object) => run('alice', 'accounts.update', { account_id: made.id, ...input }, { on });
    expect(await change({ label: 'Second', read_only: false })).toMatchObject({ id: made.id, label: 'Second', read_only: false });
    expect(await change({ label: '', api_key: 'contract-key-0002', secret: 'contract-secret-0002', password: '' })).toMatchObject({ label: null });
    expect(await listed(made.id)).toMatchObject({ label: null, read_only: false });

    await refused('bob', 'accounts.update', { account_id: made.id, label: 'Mine' }, 'NOT_FOUND', { on });
    await refused('bob', 'accounts.remove', { account_id: made.id }, 'NOT_FOUND', { on });
    expect(await run('alice', 'accounts.remove', { account_id: made.id }, { on })).toEqual({ account_id: made.id });
    expect(await listed(made.id)).toBeUndefined();
    await refused('alice', 'accounts.remove', { account_id: made.id }, 'NOT_FOUND', { on });
  });

  it('do not show their keys, in an answer or in a refusal', async () => {
    const answers = await Promise.all([
      sendCommand('alice', 'accounts.create', { source: 'db', exchange: 'kraken', label: 'Quiet', ...KEYS }, { on }),
      sendCommand('alice', 'accounts.create', { source: 'auth', exchange: 'kraken', label: 'Quiet', ...KEYS }, { on }),
      sendCommand('alice', 'accounts.create', { source: 'db', exchange: 'not an exchange', ...KEYS }, { on }),
      sendCommand('alice', 'accounts.create', { source: 'nowhere', exchange: 'kraken', ...KEYS }, { on }),
      sendCommand('alice', 'accounts.create', { source: 'db', exchange: 'kraken', ...KEYS, secret: KEYS.secret.repeat(300) }, { on }),
      sendCommand('alice', 'accounts.create', { source: 'db', exchange: 'kraken', ...KEYS, api_key: [KEYS.api_key] }, { on }),
      sendCommand('alice', 'accounts.list', {}, { on }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 400, expect.any(Number), 400, 400, 200]);
    for (const answer of answers) expect(await answer.text()).not.toMatch(/contract-(key|secret)/);
  });

  it('refuse half of a key', async () => {
    const { id: account_id } = await add('db', 'Half');
    await refused('alice', 'accounts.update', { account_id, api_key: 'only-the-key' }, 'BAD_REQUEST', { on });
    await refused('alice', 'accounts.update', { account_id, secret: 'only-the-secret' }, 'BAD_REQUEST', { on });
    await refused('alice', 'accounts.create', { source: 'db', exchange: 'kraken', api_key: ' ', secret: 'x' }, 'BAD_REQUEST', { on });
  });

  it('have one name each at auth.marketmaker.cc', async () => {
    await add('auth', 'Twice');
    const again = await refused('alice', 'accounts.create', { source: 'auth', exchange: 'kraken', label: 'Twice', ...KEYS }, 'CONFLICT', { on });
    expect(again.message).toStartWith('You already have an account with this name');
  });

  it('are shared and taken back at auth.marketmaker.cc', async () => {
    const { id: account_id } = await add('auth', 'Shared');
    const share = { account_id, email: 'e2e+bob@example.test', access_level: 'read' as const };
    const { grant } = await run('alice', 'accounts.share', share, { on });
    expect(grant).toMatchObject({ email: share.email, access_level: 'read' });
    expect((await run('alice', 'accounts.grants', { account_id }, { on })).grants).toMatchObject([{ id: grant.id, email: share.email, access_level: 'read' }]);
    expect(await listed(account_id, 'bob')).toMatchObject({ shared: true, access_level: 'read' });
    await refused('bob', 'accounts.update', { account_id, label: 'Mine' }, 'NOT_FOUND', { on });
    await refused('alice', 'accounts.share', { ...share, email: 'nobody@example.test' }, 'NOT_FOUND', { on });

    await run('alice', 'accounts.revoke', { account_id, grant_id: grant.id }, { on });
    expect(await listed(account_id, 'bob')).toBeUndefined();
    await refused('alice', 'accounts.revoke', { account_id, grant_id: grant.id }, 'NOT_FOUND', { on });
  });

  it('get a separate key for reading at auth.marketmaker.cc', async () => {
    const { id: account_id } = await add('auth', 'Two keys');
    const read_key = { api_key: 'contract-key-read', secret: 'contract-secret-read' };
    expect(await run('alice', 'accounts.update', { account_id, read_key }, { on })).toMatchObject({ has_read_key: true });
    expect(await run('alice', 'accounts.update', { account_id, read_key: null }, { on })).toMatchObject({ has_read_key: false });
  });

  it('of this server are not shared', async () => {
    const { id: account_id } = await add('db', 'Not shared');
    await refused('alice', 'accounts.grants', { account_id }, 'NOT_SUPPORTED', { on });
    await refused('alice', 'accounts.update', { account_id, read_key: null }, 'NOT_SUPPORTED', { on });
  });

  it('that nobody has are not found', async () => {
    for (const account_id of [NOWHERE, `db:${NOWHERE}`, '.', '..']) {
      await refused('alice', 'accounts.update', { account_id, label: 'x' }, 'NOT_FOUND', { on });
      await refused('alice', 'accounts.remove', { account_id }, 'NOT_FOUND', { on });
    }
  });

  it('do not change from a page that was loaded in another mode', async () => {
    const input = { source: 'db', exchange: 'kraken', label: 'Mode', ...KEYS };
    const from = (mode: string) => ({ on, headers: { 'x-profitmaker-expect-mode': mode } });
    await refused('alice', 'accounts.create', input, 'CONFLICT', from('live'));
    await refused('alice', 'accounts.create', input, 'BAD_REQUEST', from('other'));
    await run('alice', 'accounts.create', input, from('demo'));
  });

  it.each(['auth', 'db'])('accept and update a sub-account name on CEX.IO in %s without echoing it (#454, #491)', async (source) => {
    const madeRes = await sendCommand(
      'alice',
      'accounts.create',
      { source, exchange: 'cex', label: 'CEX', ...KEYS, sub_account: 'sub-main' },
      { on },
    );
    const madeRaw = await madeRes.text();
    expect(madeRes.status, madeRaw).toBe(200);
    expect(madeRaw).not.toContain('sub-main');
    const made = COMMANDS['accounts.create'].output.parse(JSON.parse(madeRaw));
    expect(made).toMatchObject({ exchange: 'cex', label: 'CEX', has_sub_account: true });

    const updatedRes = await sendCommand('alice', 'accounts.update', { account_id: made.id, sub_account: 'sub-desk' }, { on });
    const updatedRaw = await updatedRes.text();
    expect(updatedRes.status, updatedRaw).toBe(200);
    expect(updatedRaw).not.toContain('sub-desk');
    const updated = COMMANDS['accounts.update'].output.parse(JSON.parse(updatedRaw));
    expect(updated).toMatchObject({ id: made.id, exchange: 'cex', label: 'CEX', has_sub_account: true });

    const clearedRes = await sendCommand('alice', 'accounts.update', { account_id: made.id, sub_account: '' }, { on });
    const clearedRaw = await clearedRes.text();
    expect(clearedRes.status, clearedRaw).toBe(200);
    const cleared = COMMANDS['accounts.update'].output.parse(JSON.parse(clearedRaw));
    expect(cleared).toMatchObject({ id: made.id, exchange: 'cex', label: 'CEX', has_sub_account: false });

    await run('alice', 'accounts.remove', { account_id: made.id }, { on });
  });

  // sandbox reporting is implemented in the Bun server (#505); server-rs tracks key sources separately (#380).
  it.skipIf(!!Bun.env.CONTRACT_SERVER_CMD).each(['auth', 'db'])(
    'report sandbox: true only for mk_live_ keys in %s without echoing the key (#505)',
    async (source) => {
      const sandboxKey = 'mk_live_contract_0001';
      const liveRes = await sendCommand('alice', 'accounts.create', { source, exchange: 'binance', label: 'Live', ...KEYS }, { on });
      const liveRaw = await liveRes.text();
      expect(liveRes.status, liveRaw).toBe(200);
      const live = COMMANDS['accounts.create'].output.parse(JSON.parse(liveRaw));
      expect(live.sandbox).toBeUndefined();

      const madeRes = await sendCommand(
        'alice',
        'accounts.create',
        { source, exchange: 'binance', label: 'Sandbox', api_key: sandboxKey, secret: sandboxKey },
        { on },
      );
      const madeRaw = await madeRes.text();
      expect(madeRes.status, madeRaw).toBe(200);
      expect(madeRaw).not.toContain(sandboxKey);
      const made = COMMANDS['accounts.create'].output.parse(JSON.parse(madeRaw));
      expect(made).toMatchObject({ exchange: 'binance', label: 'Sandbox', sandbox: true });

      const listRes = await sendCommand('alice', 'accounts.list', {}, { on });
      const listRaw = await listRes.text();
      expect(listRes.status, listRaw).toBe(200);
      expect(listRaw).not.toContain(sandboxKey);
      const list = COMMANDS['accounts.list'].output.parse(JSON.parse(listRaw)).accounts;
      expect(list.find((a) => a.id === live.id)?.sandbox).toBeUndefined();
      expect(list.find((a) => a.id === made.id)?.sandbox).toBe(true);

      const switchedToLiveRes = await sendCommand(
        'alice',
        'accounts.update',
        { account_id: made.id, ...KEYS },
        { on },
      );
      const switchedToLiveRaw = await switchedToLiveRes.text();
      expect(switchedToLiveRes.status, switchedToLiveRaw).toBe(200);
      expect(COMMANDS['accounts.update'].output.parse(JSON.parse(switchedToLiveRaw)).sandbox).toBeUndefined();
      expect((await listed(made.id))?.sandbox).toBeUndefined();

      const switchedToSandboxRes = await sendCommand(
        'alice',
        'accounts.update',
        { account_id: made.id, api_key: sandboxKey, secret: sandboxKey },
        { on },
      );
      const switchedToSandboxRaw = await switchedToSandboxRes.text();
      expect(switchedToSandboxRes.status, switchedToSandboxRaw).toBe(200);
      expect(switchedToSandboxRaw).not.toContain(sandboxKey);
      expect(COMMANDS['accounts.update'].output.parse(JSON.parse(switchedToSandboxRaw)).sandbox).toBe(true);
      expect((await listed(made.id))?.sandbox).toBe(true);

      await run('alice', 'accounts.remove', { account_id: live.id }, { on });
      await run('alice', 'accounts.remove', { account_id: made.id }, { on });
    },
  );
});
