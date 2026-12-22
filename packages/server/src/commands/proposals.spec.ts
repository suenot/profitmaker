import { beforeAll, describe, expect, it, vi } from 'vitest';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';

/**
 * orders.propose (contract 1.7.0): an agent token proposes, the open page
 * shows it, and only the owner's page (trade access) places it, exactly once.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async (r: Request) => (/^Bearer (token|sso)$/.test(r.headers.get('authorization') ?? '') ? { id: 'u1', email: 'u@x', name: null } : null),
  getSsoContextFromRequest: async (r: Request) => (r.headers.get('authorization') === 'Bearer sso' ? { ssoUserId: 'sso-u1', bearer: 'sso' } : null),
}));
vi.mock('../services/authAccounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authAccounts')>();
  return { ...actual, fetchCredentials: async () => ({ apiKey: 'k', secret: 's' }) };
});
const shown: { type: string; payload: unknown }[] = [];
const broadcasts: { type: string; payload: unknown }[] = [];
let pageOpen = true;
vi.mock('../services/uiCommands', () => ({
  dispatchUiCommand: async (p: { type: string; payload: unknown }) => {
    if (!pageOpen) return { id: 'x', ok: false, error: 'No UI client connected' };
    shown.push({ type: p.type, payload: p.payload });
    return { id: 'x', ok: true };
  },
  broadcastUiCommand: (_u: string, type: string, payload: unknown) => broadcasts.push({ type, payload }),
}));

const { runCommand } = await import('./routes');
const { providerRegistry } = await import('../providers/registry');
const { createDemoProviderFactory } = await import('../providers/demoProvider');

beforeAll(() => {
  providerRegistry.register(createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * US_PER_MS) }));
});

const as = (who: 'token' | 'sso') => new Request('http://x/api/v2/commands/x', { headers: { authorization: `Bearer ${who}` } });
const order = { account_id: 'paper-p', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 1000 } as const;
type P = { proposal_id: string; status: string; order: { id: string; status: string } | null; message: string | null };

describe('order proposals', () => {
  it('an agent token proposes; the page shows it; only the owner places it, once', async () => {
    const proposed = (await runCommand('orders.propose', { ...order, note: 'breakout retest', wait_s: 0 }, as('token'))).value as P;
    expect(proposed.status).toBe('pending');
    expect(shown.at(-1)).toMatchObject({ type: 'propose_order', payload: { proposal_id: proposed.proposal_id, note: 'breakout retest', order: { symbol: 'BTC/USDT', side: 'buy' } } });
    await expect(runCommand('orders.confirmProposal', { proposal_id: proposed.proposal_id }, as('token'))).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    const placed = (await runCommand('orders.confirmProposal', { proposal_id: proposed.proposal_id }, as('sso'))).value as P;
    expect(placed).toMatchObject({ status: 'placed', order: { status: 'open' } });
    expect(broadcasts.at(-1)).toEqual({ type: 'proposal_settled', payload: { proposal_id: proposed.proposal_id, status: 'placed' } });
    await expect(runCommand('orders.confirmProposal', { proposal_id: proposed.proposal_id }, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST', message: 'the proposal is already placed' } });
  });

  it('a proposer waiting gets the answer; a rejected proposal cannot be placed', async () => {
    const before = shown.length;
    const waiting = runCommand('orders.propose', { ...order, wait_s: 5 }, as('token'));
    await vi.waitFor(() => expect(shown.length).toBe(before + 1));
    const id = (shown.at(-1)!.payload as { proposal_id: string }).proposal_id;
    await runCommand('orders.rejectProposal', { proposal_id: id }, as('sso'));
    expect(((await waiting).value as P).status).toBe('rejected');
    await expect(runCommand('orders.confirmProposal', { proposal_id: id }, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST', message: 'the proposal is already rejected' } });
  });

  it('needs an open page, and a limit proposal needs a price', async () => {
    pageOpen = false;
    await expect(runCommand('orders.propose', { ...order, wait_s: 0 }, as('token'))).rejects.toMatchObject({ body: { code: 'NO_UI_CLIENT' } });
    pageOpen = true;
    const { price: _p, ...noPrice } = order;
    await expect(runCommand('orders.propose', { ...noPrice, wait_s: 0 }, as('token'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(runCommand('orders.confirmProposal', { proposal_id: 'nope' }, as('sso'))).rejects.toMatchObject({ body: { code: 'NOT_FOUND' } });
  });
});
