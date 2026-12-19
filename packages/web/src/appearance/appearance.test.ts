import { describe, expect, it } from 'vitest';
import { applyAppearance, DEFAULT_APPEARANCE, normalizeAppearance } from './appearance';

const themes = [{ id: 'graphite' }, { id: 'onyx' }, { id: 'gold' }, { id: 'dusk' }, { id: 'ladder' }];

describe('appearance', () => {
  it('reads the React client choice and maps its palettes to catalog themes', () => {
    const a = normalizeAppearance({ mode: 'light', darkTheme: 'ladder-night', lightTheme: 'daylight', accent: 'violet', priceColors: 'inverted', grain: true, scale: 'huge' }, themes);
    expect(a).toEqual({ ...DEFAULT_APPEARANCE, mode: 'light', darkTheme: 'ladder', lightTheme: 'onyx', accent: 'violet', priceColors: 'inverted', grain: true });
    expect(normalizeAppearance(null, themes)).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ darkTheme: 'nope', customAccent: 'red' }, themes)).toMatchObject({ darkTheme: 'graphite', customAccent: '#b9f34c' });
  });

  it('sets the theme, mode and choices as data attributes', () => {
    const el = document.createElement('html');
    const t = applyAppearance({ ...DEFAULT_APPEARANCE, mode: 'system', lightTheme: 'onyx', accent: 'custom', customAccent: '#ff0000', radius: 'none' }, false, el);
    expect(t).toEqual({ id: 'onyx', mode: 'light' });
    expect(el.dataset).toMatchObject({ theme: 'onyx', mode: 'light', accent: 'custom', radius: 'none' });
    expect(el.classList.contains('light')).toBe(true);
    expect(el.style.getPropertyValue('--custom-accent')).toBe('#ff0000');
    applyAppearance(DEFAULT_APPEARANCE, true, el);
    expect(el.dataset.accent).toBeUndefined();
    expect(el.dataset).toMatchObject({ theme: 'graphite', mode: 'dark' });
  });
});
