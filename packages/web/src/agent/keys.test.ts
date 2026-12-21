import { describe, expect, it } from 'vitest';
import { ENTER_SETTLE_MS, enterPacer, isToggleChord, keyRoute } from './keys';

const key = (over: Partial<KeyboardEvent>) => ({ key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });

describe('keys of the agent terminal', () => {
  it('takes Ctrl+` by the physical key and leaves the rest to the program', () => {
    expect(isToggleChord(key({ code: 'Backquote', key: 'ё', ctrlKey: true }))).toBe(true);
    expect(isToggleChord(key({ code: 'Backquote', key: '~', ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(keyRoute(key({ code: 'Backquote', key: '`', ctrlKey: true }))).toBe('page');
    expect(keyRoute(key({ key: 'Enter', shiftKey: true }))).toBe('newline');
    expect(keyRoute(key({ key: 'Enter' }))).toBe('program');
    expect(keyRoute(key({ key: 'Escape' }))).toBe('program');
    expect(keyRoute(key({ key: 'c', ctrlKey: true }))).toBe('program');
  });

  it('holds an Enter that comes right after a pasted chunk, and what follows it', () => {
    const sent: string[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    let now = 0;
    const type = enterPacer((c) => sent.push(c), () => now, (fn, ms) => timers.push({ fn, ms }));
    type('hello');
    now = 50;
    type('\r');
    type('x');
    expect(sent).toEqual(['hello']);
    expect(timers.map((t) => t.ms)).toEqual([ENTER_SETTLE_MS - 50]);
    timers[0]!.fn();
    expect(sent).toEqual(['hello', '\r', 'x']);
  });

  it('never holds typed keys or an Enter after an arrow key', () => {
    const sent: string[] = [];
    const type = enterPacer((c) => sent.push(c), () => 0, () => { throw new Error('held'); });
    for (const c of ['a', '\r', '\x1b[A', '\r']) type(c);
    expect(sent).toEqual(['a', '\r', '\x1b[A', '\r']);
  });
});
