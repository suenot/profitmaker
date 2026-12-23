import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import DocsBody, { BUNDLED_CATALOG, commandReference } from './docs/Docs';
import ModuleStoreBody from './modules/ModuleStore';
import { envFor, fakeData, tick } from './testing';

const MOD = { id: 'arb', npmName: 'profitmaker-module-arb', version: '1.0.0', enabled: true, manifest: { displayName: 'Arbitrage', description: 'Spreads between exchanges' } };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

let calls: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
function stubFetch(canManage: boolean, installAnswer: unknown = { module: { ...MOD, enabled: true } }, searchExtra: { npmError?: string } = {}) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ method: init.method ?? 'GET', url, headers, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const u = new URL(url);
    if (u.pathname === '/api/modules') return json({ modules: [MOD], viewer: { canManage } });
    if (u.pathname === '/api/v2/commands') return json({ contract_version: '1.7.0', commands: [...BUNDLED_CATALOG, { name: 'alerts.create', description: 'Create a price alert.', access: 'write', target: 'server' }] });
    if (u.pathname === '/api/modules/install') return json(installAnswer);
    if (u.pathname === '/api/modules/search') return json({ results: [{ name: 'profitmaker-module-arb', version: '1.1.0' }, { name: 'profitmaker-module-grid', version: '0.2.0', description: 'Grid bot' }], ...searchExtra });
    return json({ ok: true });
  });
}

function mount(Body: typeof ModuleStoreBody, type: string, settings = { builtinOff: () => [] as string[], modulesOff: () => [] as string[], set: vi.fn() }) {
  const f = fakeData();
  const r = envFor(type, {}, f.data, {
    system: {
      connection: { serverUrl: () => 'http://localhost:3001' } as never,
      stream: { state: () => 'open', failures: () => 0, connectionId: () => 'c1', reconnect: () => undefined },
      runtime: () => null,
      target: { baseUrl: () => 'http://localhost:3001', token: () => 'tok' },
      settings,
      modules: { errors: () => ({ arb: 'built with SDK 1 for the old React client: rebuild it with @profitmaker/module-sdk 3' }), loaded: () => [], reload: async () => undefined },
      accounts: { manageable: () => false, open: () => undefined },
    },
  });
  render(() => <Body {...r.env} />);
  return settings;
}
const settle = async () => {
  for (let i = 0; i < 4; i++) await tick();
  flush();
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Module Store', () => {
  it('switches a built-in widget off and on for the user; the store itself stays on', async () => {
    stubFetch(false);
    const s = mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('switch', { name: 'Show Chart' }));
    expect(s.set).toHaveBeenLastCalledWith('builtinWidgets.disabled', ['chart']);
    expect(document.querySelector('[data-pm-builtin="system.moduleStore"]')!.textContent).toContain('always on');
  });

  it('lists installed modules; a user hides one for themselves and gets no lifecycle controls', async () => {
    stubFetch(false);
    const s = mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Installed' }));
    flush();
    expect(document.querySelector('[data-pm-module="arb"]')!.textContent).toContain('profitmaker-module-arb@1.0.0');
    expect(screen.queryByText('Uninstall')).toBeNull();
    expect(document.querySelector('[data-pm-module-state]')!.textContent).toBe('enabled');
    fireEvent.click(screen.getByRole('switch', { name: 'Show Arbitrage in my terminal' }));
    expect(s.set).toHaveBeenLastCalledWith('modules.disabled', ['arb']);
  });

  it('an operator uninstalls after a confirmation, with the operator token in its own header', async () => {
    stubFetch(false);
    localStorage.setItem('pm.modules-admin-token', 'op-secret');
    mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Installed' }));
    flush();
    fireEvent.click(screen.getByText('Uninstall'));
    flush();
    expect(screen.getByText('Remove Arbitrage from the server?')).toBeTruthy();
    fireEvent.click(screen.getAllByText('Uninstall').at(-1)!);
    await settle();
    const del = calls.find((c) => c.method === 'DELETE')!;
    expect(new URL(del.url).pathname).toBe('/api/modules/arb');
    expect(del.headers['x-modules-admin-token']).toBe('op-secret');
    expect(calls.filter((c) => c.method === 'GET').every((c) => !('x-modules-admin-token' in c.headers))).toBe(true);
    expect(screen.getByText('Uninstall Arbitrage: done')).toBeTruthy();
  });

  it('searches npm, marks what is installed, and installs after a warning', async () => {
    stubFetch(true);
    mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Browse' }));
    flush();
    fireEvent.input(screen.getByLabelText('Search modules'), { target: { value: 'grid' } });
    fireEvent.click(screen.getByText('Search'));
    await settle();
    expect(document.querySelector('[data-pm-module-hit="profitmaker-module-arb"]')!.textContent).toContain('installed 1.0.0');
    fireEvent.click(screen.getByText('Install'));
    flush();
    expect(screen.getByText('Install profitmaker-module-grid@0.2.0? It runs third-party code on the server.')).toBeTruthy();
    fireEvent.click(screen.getAllByText('Install').at(-1)!);
    await settle();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(new URL(post.url).pathname).toBe('/api/modules/install');
    expect(post.body).toEqual({ name: 'profitmaker-module-grid', version: '0.2.0' });
  });

  it('lists the modules as soon as the tab opens, upgrades one, and says when npm is missing', async () => {
    stubFetch(true, undefined, { npmError: 'npm registry unreachable' });
    mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Browse' }));
    await settle();
    expect(document.querySelectorAll('[data-pm-module-hit]')).toHaveLength(2);
    expect(document.body.textContent).toContain('npm is not available, so only the terminal\'s own modules are listed: npm registry unreachable');
    fireEvent.click(screen.getByText('Upgrade'));
    flush();
    expect(screen.getByText('Upgrade profitmaker-module-arb to 1.1.0? It runs third-party code on the server.')).toBeTruthy();
    fireEvent.click(screen.getByText('Upgrade'));
    await settle();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'profitmaker-module-arb', version: '1.1.0' });
    expect(screen.getByText('Upgrade profitmaker-module-arb: done')).toBeTruthy();
  });

  it('installs from an https link only, and names its host in the question', async () => {
    stubFetch(true);
    mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Browse' }));
    await settle();
    const field = screen.getByLabelText(/Paste the https link/);
    const button = () => screen.getByText('Install from link') as HTMLButtonElement;
    for (const bad of ['', 'files.example/m.tgz', 'http://files.example/m.tgz']) {
      fireEvent.input(field, { target: { value: bad } });
      flush();
      expect(button().disabled).toBe(true);
    }
    fireEvent.input(field, { target: { value: ' https://files.example/m-1.0.0.tgz?key=k ' } });
    flush();
    fireEvent.click(button());
    flush();
    expect(screen.getByText('Install the module from files.example? It runs third-party code on the server.')).toBeTruthy();
    fireEvent.click(button());
    await settle();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ url: 'https://files.example/m-1.0.0.tgz?key=k' });
  });

  it('offers no install from a link to a user who may not manage modules', async () => {
    stubFetch(false);
    mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Browse' }));
    await settle();
    expect(screen.queryByText('Install from link')).toBeNull();
    expect(screen.getByText('an operator installs')).toBeTruthy();
  });

  it('says so when an installed module did not start, and every server-wide change asks first', async () => {
    stubFetch(true, { module: { ...MOD, error: 'boom at start' } });
    mount(ModuleStoreBody, 'system.moduleStore');
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Installed' }));
    flush();
    fireEvent.click(screen.getByText('Disable for everyone'));
    flush();
    expect(screen.getByText('Stop Arbitrage for every user of this server?')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'Browse' }));
    flush();
    fireEvent.click(screen.getByText('Search'));
    await settle();
    fireEvent.click(screen.getByText('Install'));
    flush();
    fireEvent.click(screen.getAllByText('Install').at(-1)!);
    await settle();
    expect(screen.getByText('Install profitmaker-module-grid: the module did not start: boom at start')).toBeTruthy();
  });
});

describe('API & Agents', () => {
  it('lists the catalog by domain, trade commands as terminal only, and filters it', async () => {
    const all = commandReference();
    const orders = all.find((d) => d.domain === 'orders')!;
    // Placing and canceling stay in the terminal; an agent proposes an order and may withdraw it (orders.propose).
    expect(orders.commands.filter((c) => c.tool !== null).map((c) => c.name)).toEqual(['orders.propose', 'orders.rejectProposal']);
    expect(commandReference('ticker').flatMap((d) => d.commands.map((c) => c.tool))).toContain('market_ticker');
    // A key is typed by its owner, never by an agent.
    const assetfeed = all.find((d) => d.domain === 'assetfeed')!;
    expect(assetfeed.commands.filter((c) => c.tool !== null).map((c) => c.name)).toEqual(['assetfeed.mentions', 'assetfeed.key']);
    stubFetch(false);
    mount(DocsBody as never, 'system.docs');
    await settle();
    expect(document.querySelector('[data-pm-volatile="env"]')!.textContent).toBe('http://localhost:3001');
    fireEvent.click(screen.getByRole('radio', { name: 'Agents · MCP' }));
    flush();
    expect(document.body.textContent).toContain('"PROFITMAKER_URL": "http://localhost:3001"');
    expect(document.querySelector('[data-pm-docs-source]')!.textContent).toContain('commands of this server, contract 1.7.0');
    fireEvent.input(screen.getByLabelText('Filter commands'), { target: { value: 'price alert' } });
    flush();
    expect(document.body.textContent).toContain('alerts_create');
    fireEvent.input(screen.getByLabelText('Filter commands'), { target: { value: 'cancelAll' } });
    flush();
    expect(document.querySelectorAll('[data-pm-docs-domain]')).toHaveLength(1);
    expect(document.body.textContent).toContain('terminal only');
  });
});
