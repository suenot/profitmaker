import { describe, expect, it } from 'vitest';
import { BUILTIN_WIDGET_TYPES } from '@profitmaker/types';
import { BUILTIN_WIDGETS } from './catalog';
import { widgetModule } from './registry';

describe('the widget catalog', () => {
  it('has exactly the types the server offers to agents, plus the system pages', () => {
    const types = BUILTIN_WIDGETS.map((w) => w.type).filter((t) => !t.startsWith('system.'));
    expect(types.sort()).toEqual([...BUILTIN_WIDGET_TYPES].sort());
  });

  it('has a body for every type, and a settings panel where it says so', () => {
    for (const w of BUILTIN_WIDGETS) {
      const mod = widgetModule(w.type);
      expect(mod, w.type).toBeDefined();
      expect(mod!.Settings !== undefined, `${w.type} settings`).toBe(w.hasSettings === true);
    }
  });
});
