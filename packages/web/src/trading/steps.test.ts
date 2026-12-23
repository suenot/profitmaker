import { describe, expect, it } from 'vitest';
import { FIRST_STEPS, durationText, readDuration, readSteps, stepDrafts, stepsText, withStep } from './steps';

const S = 1_000_000;

describe('a distance by time as the form edits it', () => {
  it('reads a time the way people write it, and writes it back', () => {
    for (const [text, us] of [['30', 30 * S], ['30s', 30 * S], ['1m 30s', 90 * S], ['1M30S', 90 * S], ['1.5h', 5400 * S], ['2d', 172_800 * S], ['0,5s', S / 2]] as const) {
      expect(readDuration(text)).toBe(us);
      expect(readDuration(durationText(us))).toBe(us);
    }
    for (const bad of ['', 'soon', '30x', '-5s', '5 m m']) expect(readDuration(bad)).toBeUndefined();
    expect(durationText(5_400 * S)).toBe('1h 30m');
  });

  it('turns rows into steps and back', () => {
    const rows = [{ percent: '10', until: '30s' }, { percent: '2', until: '1m' }, { percent: '0.5', until: '' }];
    expect(stepDrafts(FIRST_STEPS)).toEqual(rows);
    expect(readSteps(rows)).toEqual(FIRST_STEPS);
    expect(stepsText(FIRST_STEPS)).toBe('10%, 2% after 30s, 0.5% after 1m');
  });

  it('refuses rows that are not steps', () => {
    const second = { percent: '1', until: '' };
    expect(readSteps([{ percent: '10', until: 'soon' }, second])).toEqual({ error: 'enter until when each step lasts, for example 30s or 5m' });
    expect(readSteps([{ percent: '10', until: '0' }, second])).toEqual({ error: 'each step must last longer than the one before it' });
    expect(readSteps([{ percent: '10', until: '31d' }, second])).toEqual({ error: 'the last step must start within 30d' });
    expect(readSteps([])).toEqual({ error: 'add a step' });
  });

  it('adds a step that ends twice as late, up to ten', () => {
    const rows = withStep(stepDrafts(FIRST_STEPS));
    expect(rows.slice(2)).toEqual([{ percent: '0.5', until: '2m' }, { percent: '', until: '' }]);
    expect(withStep([{ percent: '3', until: '' }])[0]).toEqual({ percent: '3', until: '30s' });
    let many = rows;
    for (let i = 0; i < 12; i++) many = withStep(many);
    expect(many).toHaveLength(10);
  });
});
