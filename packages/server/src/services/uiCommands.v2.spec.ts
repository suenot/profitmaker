import { describe, expect, it } from 'vitest';
import { dispatchUiCommand, resolveUiCommand, setUiCommandsV2 } from './uiCommands';
import { emitStateChanged, setStateEventsV2 } from './stateEvents';

describe('ui:command and state:changed reach v2 stream sockets', () => {
  it('a command goes to the v2 page and its ui:result settles it', async () => {
    const sent: Array<{ userId: string; id: string; type: string }> = [];
    setUiCommandsV2({ count: (userId) => (userId === 'u1' ? 1 : 0), send: (userId, c) => sent.push({ userId, id: c.id, type: c.type }) });
    const pending = dispatchUiCommand({ userId: 'u1', type: 'add_widget', payload: { type: 'chart' }, timeoutMs: 1000 });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    resolveUiCommand('u2', { id: sent[0]!.id, ok: false, error: 'from a stranger' });
    resolveUiCommand('u1', { id: sent[0]!.id, ok: true, data: { widgetId: 'w' } });
    expect(await pending).toEqual({ id: sent[0]!.id, ok: true, error: undefined, data: { widgetId: 'w' } });
    expect(await dispatchUiCommand({ userId: 'nobody', type: 'x', payload: null })).toMatchObject({ ok: false, error: 'No UI client connected' });
  });

  it('state changes are sent with a growing revision', () => {
    const got: Array<{ userId: string; rev: number }> = [];
    setStateEventsV2((userId, event) => got.push({ userId, rev: event.rev }));
    emitStateChanged({ userId: 'u9', domain: 'widget', action: 'updated', id: 'w', data: {} });
    emitStateChanged({ userId: 'u9', domain: 'widget', action: 'deleted', id: 'w', data: {} });
    expect(got).toEqual([{ userId: 'u9', rev: 1 }, { userId: 'u9', rev: 2 }]);
  });
});
