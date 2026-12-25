/** Commands that an open terminal page carries out: the server passes them on and brings the answer back. */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { refused, run, StreamClient } from '../src/client';

const DASHBOARD = '00000000-0000-4000-8000-00000000da5b';

describe('commands to the page', () => {
  let page: StreamClient;
  beforeEach(async () => {
    page = await StreamClient.signedIn('alice');
  });
  afterEach(() => page.close());

  it('reach the page of the same person, and its answer comes back', async () => {
    const answer = run('alice', 'dashboards.setActive', { dashboard_id: DASHBOARD });
    const asked = await page.next('ui:command');
    expect(asked).toMatchObject({ type: 'set_active_dashboard', payload: { dashboardId: DASHBOARD } });
    page.send({ op: 'ui:result', command_id: asked.command_id, ok: true, data: { shown: DASHBOARD } });
    expect(await answer).toEqual({ ok: true, command_id: asked.command_id, data: { shown: DASHBOARD } });
  });

  it('are refused with the reason of the page', async () => {
    const answer = refused('alice', 'dashboards.setActive', { dashboard_id: DASHBOARD }, 'BAD_REQUEST');
    const asked = await page.next('ui:command');
    page.send({ op: 'ui:result', command_id: asked.command_id, ok: false, error: 'There is no such dashboard' });
    expect((await answer).message).toBe('There is no such dashboard');
  });

  it('are answered by their person only', async () => {
    const other = await StreamClient.signedIn('bob');
    const answer = run('alice', 'dashboards.setActive', { dashboard_id: DASHBOARD });
    const asked = await page.next('ui:command');
    other.send({ op: 'ui:result', command_id: asked.command_id, ok: false, error: 'from a stranger' });
    // A round trip: the server has read the stranger's answer before the right one.
    const ping = other.id();
    other.send({ op: 'ping', id: ping });
    await other.next('pong', (m) => m.id === ping);
    page.send({ op: 'ui:result', command_id: asked.command_id, ok: true });
    expect(await answer).toMatchObject({ ok: true });
    expect(other.messages.some((m) => m.op === 'ui:command')).toBe(false);
    await other.close();
  });
});
