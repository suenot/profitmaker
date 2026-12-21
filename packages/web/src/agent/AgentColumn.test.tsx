import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, createStore, flush } from 'solid-js';
import type { Prefs } from '../state/prefs';
import { initialPrefs } from '../state/prefs';
import type { ProposalView } from '../sync/bus';
import AgentColumn from './AgentColumn';
import { fakeHost, fakeSockets, fakeStatus, fakeTerminal, settle } from './testing';

afterEach(cleanup);

const PROPOSAL: ProposalView = {
  proposal_id: 'p1',
  status: 'pending',
  expires_ts_us: (Date.now() + 600_000) * 1000,
  note: null,
  order: { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 88000 },
} as ProposalView;

async function setup(status = fakeStatus()) {
  const { host, state } = fakeHost(status);
  const sockets = fakeSockets();
  const term = fakeTerminal();
  const [doc, setDoc] = createStore({ ...initialPrefs(), agent_open: true });
  const prefs = { state: doc, set: (k: string, v: unknown) => setDoc((d) => void ((d as unknown as Record<string, unknown>)[k] = v)) } as unknown as Prefs;
  const [proposals, setProposals] = createSignal<readonly ProposalView[]>([]);
  const [symbol, setSymbol] = createSignal('BTC/USDT');
  const query = vi.fn(async () => ({ proposal_id: 'p1', status: 'placed', order: { id: 'o-9' }, message: null }));
  const bus = {
    proposals,
    dismissProposal: () => setProposals([]),
    holdProposal: () => undefined,
    accounts: () => [{ id: 'a1', label: 'Paper Binance' }],
    query,
    focus: () => ({ dashboard: null, widget: { id: 'w', type: 'orderbook', title: 'Order Book' }, group: { exchange: 'binance', market: 'spot', symbol: symbol() }, chart: null }),
  } as never;
  const onShown = vi.fn();
  const onClose = vi.fn();
  const view = render(() => (
    <AgentColumn bus={bus} prefs={prefs} target={{ baseUrl: () => '', token: () => 'page' }} onClose={onClose} onShown={onShown} host={host} mount={term.mount} open={sockets.open} />
  ));
  await settle();
  flush();
  const live = async () => {
    sockets.list.at(-1)!.on.onReady({ alive: true, exitCode: null });
    flush();
  };
  return { view, host, state, sockets, term, doc, prefs, setProposals, setSymbol, query, onShown, onClose, live };
}

const column = () => document.querySelector<HTMLElement>('[data-pm-agent]')!;

describe('agent column', () => {
  it('opens the session of the agent, passes keys to it and leaves it running when closed', async () => {
    const t = await setup();
    expect(column().textContent).toContain('Starting Claude Code…');
    await t.live();
    expect(column().textContent).not.toContain('Starting');
    t.term.type('ls\r');
    expect(new TextDecoder().decode(t.sockets.list[0]!.sent[0])).toBe('ls\r');
    expect(t.onShown.mock.calls).toEqual([[true]]);
    expect(document.documentElement.style.getPropertyValue('--pm-dock')).toBe('440px');
    fireEvent.click(screen.getByLabelText('Close (Ctrl+`)'));
    expect(t.onClose).toHaveBeenCalled();
    t.view.unmount();
    expect(t.onShown.mock.calls).toEqual([[true], [false]]);
    expect(t.sockets.list[0]!.closed).toBe(true);
    expect(t.host.end).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue('--pm-dock')).toBe('');
  });

  it('says what the agent sees and follows a change of the pair', async () => {
    const t = await setup();
    const line = () => document.querySelector('[data-pm-agent-sees]')!.textContent;
    expect(line()).toBe('Agent sees: Order Book, BTC/USDT on Binance spot');
    t.setSymbol('ETH/USDT');
    flush();
    expect(line()).toBe('Agent sees: Order Book, ETH/USDT on Binance spot');
  });

  it('shows a proposed order above the terminal and places it on Confirm', async () => {
    const t = await setup();
    await t.live();
    expect(column().querySelector('[data-pm-proposals]')).toBeNull();
    t.setProposals([PROPOSAL]);
    flush();
    expect(column().querySelector('[data-pm-proposal="p1"]')!.textContent).toContain('BUY0.01BTC/USDT');
    fireEvent.click(screen.getByText('Confirm and place'));
    await settle();
    flush();
    expect(t.query).toHaveBeenCalledWith('orders.confirmProposal', { proposal_id: 'p1' });
    expect(column().textContent).toContain('Placed: order o-9.');
  });

  it('saves the settings on the host and connects again', async () => {
    const t = await setup();
    await t.live();
    fireEvent.click(screen.getByLabelText('Agent settings'));
    flush();
    const form = document.querySelector('[data-pm-agent-settings]')!;
    expect(form.textContent).not.toContain('Saving ends the running session');
    fireEvent.click(screen.getByText('Read only'));
    fireEvent.click(screen.getByLabelText('Codex'));
    flush();
    expect(form.textContent).toContain('It sees the screen and market data, and changes nothing.');
    expect(form.textContent).toContain('Saving ends the running session');
    fireEvent.click(screen.getByText('Save'));
    await settle();
    flush();
    expect(t.host.setPolicy).toHaveBeenCalledWith({ presets: { claude: true, codex: true }, access: 'read', accounts: false, ttl_s: 43_200 });
    expect(document.querySelector('[data-pm-agent-settings]')).toBeNull();
    expect(t.sockets.list).toHaveLength(2);
    // Both agents can run now: the header switches between them.
    fireEvent.click(screen.getByText('Codex'));
    await settle();
    flush();
    expect(t.doc.agent_preset).toBe('codex');
    expect(t.host.ensure).toHaveBeenLastCalledWith('codex');
  });

  it('keeps the form open with the reason when the host refuses the settings', async () => {
    const t = await setup();
    t.host.setPolicy.mockRejectedValue(new Error('the policy file is read-only'));
    fireEvent.click(screen.getByLabelText('Agent settings'));
    flush();
    fireEvent.click(screen.getByText('Save'));
    await settle();
    flush();
    expect(document.querySelector('[data-pm-agent-settings]')!.textContent).toContain('the policy file is read-only');
  });

  it('offers a new start when the agent ended and when it lost the terminal', async () => {
    const t = await setup();
    await t.live();
    t.sockets.list[0]!.on.onExit(0);
    flush();
    expect(document.querySelector('[data-pm-agent-strip]')!.textContent).toContain('Claude Code ended.');
    t.state.status.sessions[0]!.alive = false;
    fireEvent.click(screen.getByText('Start again'));
    await settle();
    await t.live();
    t.state.status.sessions[1]!.connected = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    flush();
    expect(document.querySelector('[data-pm-agent-strip]')!.textContent).toContain('can no longer reach the terminal');
    fireEvent.click(screen.getByText('Restart'));
    await settle();
    expect(t.host.end).toHaveBeenCalledWith('s2');
    expect(t.host.ensure).toHaveBeenCalledTimes(3);
  });

  it('resizes with the keyboard inside its limits and goes back to the usual width', async () => {
    const t = await setup();
    const edge = screen.getByRole('separator');
    fireEvent.keyDown(edge, { key: 'ArrowLeft', shiftKey: true });
    flush();
    expect(t.doc.agent_width).toBe(504);
    expect(column().style.width).toBe('504px');
    for (let i = 0; i < 10; i++) {
      fireEvent.keyDown(edge, { key: 'ArrowRight', shiftKey: true });
      flush();
    }
    expect(t.doc.agent_width).toBe(320);
    fireEvent.dblClick(edge);
    flush();
    expect(t.doc.agent_width).toBe(440);
  });
});
