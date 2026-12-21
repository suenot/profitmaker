import { describe, expect, it } from 'vitest';
import { flush } from 'solid-js';
import { HostError } from './host';
import { createAgentSession } from './session';
import { CLOSE } from './socket';
import { fakeHost, fakeSockets, fakeStatus, fakeTerminal, settle } from './testing';

function setup(status = fakeStatus()) {
  const { host, state } = fakeHost(status);
  const sockets = fakeSockets();
  const term = fakeTerminal();
  const timers: { fn: () => void; ms: number; off: boolean }[] = [];
  const session = createAgentSession({
    host,
    preset: 'claude',
    open: sockets.open,
    later: (fn, ms) => {
      const t = { fn, ms, off: false };
      timers.push(t);
      return () => void (t.off = true);
    },
  });
  session.attach(term.terminal);
  const kind = () => {
    flush();
    return session.view().kind;
  };
  const last = () => sockets.list.at(-1)!;
  const live = async () => {
    await session.connect();
    last().on.onReady({ alive: true, exitCode: null });
  };
  return { host, state, sockets, term, timers, session, kind, last, live };
}

describe('agent session', () => {
  it('starts a session, opens its terminal with the size and shows its output', async () => {
    const t = setup();
    await t.session.connect();
    expect(t.kind()).toBe('connecting');
    expect(t.last()).toMatchObject({ url: 'ws://host/api/v1/terminal', ticket: 'ticket-s1', sizes: [{ cols: 80, rows: 24 }] });
    t.last().on.onBytes(new TextEncoder().encode('hi'));
    t.last().on.onReady({ alive: true, exitCode: null });
    expect(t.kind()).toBe('live');
    expect(t.term.written).toEqual(['hi']);
    t.session.send(new TextEncoder().encode('ls'));
    expect(t.last().sent).toHaveLength(1);
  });

  it('comes back after a dropped connection, waiting longer each time', async () => {
    const t = setup();
    await t.live();
    t.last().on.onClose(1006);
    expect(t.kind()).toBe('connecting');
    t.host.status.mockRejectedValue(new HostError('OFFLINE', 'gone'));
    t.timers.at(-1)!.fn();
    await settle();
    expect(t.kind()).toBe('offline');
    t.timers.at(-1)!.fn();
    await settle();
    expect(t.timers.map((x) => x.ms)).toEqual([1000, 2000, 4000]);
    t.host.status.mockImplementation(async () => t.state.status);
    t.timers.at(-1)!.fn();
    await settle();
    t.last().on.onReady({ alive: true, exitCode: null });
    expect(t.kind()).toBe('live');
    expect(t.last().ticket).toBe('ticket-s1');
    t.last().on.onClose(1006);
    expect(t.timers.at(-1)!.ms).toBe(1000);
  });

  it('stays put when another window took the terminal, and reconnects at once when it was only slow', async () => {
    const t = setup();
    await t.live();
    t.last().on.onClose(CLOSE.SLOW);
    await settle();
    expect(t.sockets.list).toHaveLength(2);
    t.last().on.onClose(CLOSE.REPLACED);
    expect(t.kind()).toBe('replaced');
    expect(t.timers).toHaveLength(0);
  });

  it('keeps the end of the program on the screen and starts a new session when asked', async () => {
    const t = setup();
    await t.live();
    t.last().on.onExit(1);
    t.last().on.onClose(1000);
    flush();
    expect(t.session.view()).toEqual({ kind: 'ended', code: 1 });
    expect(t.timers).toHaveLength(0);
    t.state.status.sessions[0]!.alive = false;
    await t.session.connect();
    expect(t.last().ticket).toBe('ticket-s2');
  });

  it('restart ends the running session; a session without access is replaced on its own', async () => {
    const t = setup();
    await t.live();
    await t.session.connect(true);
    expect(t.host.end).toHaveBeenCalledWith('s1');
    expect(t.last().ticket).toBe('ticket-s2');
    t.last().on.onReady({ alive: true, exitCode: null });
    t.state.status.sessions[0]!.connected = false;
    await t.session.check();
    flush();
    expect(t.session.lost()).toBe(true);
    await t.session.connect();
    flush();
    expect(t.host.end).toHaveBeenLastCalledWith('s2');
    expect(t.session.lost()).toBe(false);
    expect(t.last().ticket).toBe('ticket-s3');
  });

  it('says what is missing: no agent, all switched off, a refusal of the host', async () => {
    const none = setup(fakeStatus({ presets: [{ id: 'claude', label: 'Claude Code', available: false, enabled: true }] }));
    await none.session.connect();
    expect(none.kind()).toBe('none');
    const off = setup(fakeStatus({ presets: [{ id: 'claude', label: 'Claude Code', available: true, enabled: false }] }));
    await off.session.connect();
    expect(off.kind()).toBe('off');
    const refused = setup();
    refused.host.ensure.mockRejectedValue(new HostError('LAUNCH_FAILED', 'claude did not start'));
    await refused.session.connect();
    flush();
    expect(refused.session.view()).toEqual({ kind: 'error', message: 'claude did not start' });
    expect(refused.timers).toHaveLength(0);
  });

  it('drops an attempt that a later one or the closing of the column replaced', async () => {
    const t = setup();
    const first = t.session.connect();
    const second = t.session.connect();
    await Promise.all([first, second]);
    expect(t.sockets.list).toHaveLength(1);
    const third = t.session.connect();
    t.session.dispose();
    await third;
    expect(t.sockets.list).toHaveLength(1);
    expect(t.sockets.list[0]!.closed).toBe(true);
    expect(t.term.terminal.dispose).toHaveBeenCalled();
    expect(t.host.end).not.toHaveBeenCalled();
  });
});
