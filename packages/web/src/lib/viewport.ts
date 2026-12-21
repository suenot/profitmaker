/**
 * The part of the window that widgets have: without the agent column, which
 * says its width in --pm-dock on <html> (0 on a phone, see styles.css).
 */
export function freeViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1440, height: 900 };
  const dock = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pm-dock')) || 0;
  return { width: window.innerWidth - dock, height: window.innerHeight };
}
