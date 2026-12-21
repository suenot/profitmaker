import { describe, expect, it } from 'vitest';
import { parseCssColor } from './palette';

describe('parseCssColor (no canvas readback, #288)', () => {
  it('reads the forms getComputedStyle answers with', () => {
    expect(parseCssColor('rgb(18, 154, 90)')).toBe('#129a5a');
    expect(parseCssColor('rgba(223, 67, 122, 0.16)')).toBe('#df437a29');
    expect(parseCssColor('rgb(223 67 122 / 50%)')).toBe('#df437a80');
    expect(parseCssColor('color(srgb 0.5 0.25 1)')).toBe('#8040ff');
    expect(parseCssColor('color(srgb 1 0 0 / 0.5)')).toBe('#ff000080');
    expect(parseCssColor('#e6e6f0')).toBe('#e6e6f0');
    expect(parseCssColor('#fff')).toBe('#ffffff');
    expect(parseCssColor('#ffa1008c')).toBe('#ffa1008c');
    expect(parseCssColor('transparent')).toBe('#00000000');
  });

  it('leaves other color spaces to the canvas', () => {
    expect(parseCssColor('oklch(0.7 0.1 200)')).toBeNull();
    expect(parseCssColor('lab(50 20 30)')).toBeNull();
  });
});
