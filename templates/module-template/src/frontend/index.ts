import './style.css';
import { defineModule, defineWidget, type WidgetContext } from '@profitmaker/module-sdk/v2';

/**
 * Example widget frontend (module SDK 2): plain DOM, no framework. A widget is
 * `mount(el, ctx)`; it returns how to dispose. Everything opened through
 * `ctx` (group listeners, market data) also closes with the widget.
 */

/** A small element helper. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** The group's ticker, the label from the config and the backend heartbeat. */
function mountHello(el: HTMLElement, ctx: WidgetContext) {
  const root = h('div', 'pm-example-widget');
  const title = h('div', 'pm-example-widget__title');
  const pair = h('div');
  const price = h('div', 'pm-example-widget__price', '—');
  const beat = h('div', 'pm-example-widget__hint', 'backend heartbeat: —');
  root.append(title, pair, price, beat);
  el.append(root);

  const showLabel = (config: Readonly<Record<string, unknown>>) => (title.textContent = (config.label as string) || 'Example');
  showLabel(ctx.config());
  const offConfig = ctx.onConfig(showLabel);

  // The group's instrument; a new group stops the old ticker before the new one starts.
  let offTicker: (() => void) | null = null;
  const offGroup = ctx.group.subscribe((group) => {
    offTicker?.();
    offTicker = null;
    if (!group?.exchange || !group.market || !group.symbol) {
      pair.textContent = "Select an exchange and symbol for this widget's group to see data.";
      price.textContent = '—';
      return;
    }
    pair.textContent = `${group.exchange} · ${group.symbol}`;
    offTicker = ctx.market({ exchange: group.exchange, market: group.market, symbol: group.symbol, type: 'ticker' }, (s) => {
      price.textContent = s.ticker?.last != null ? String(s.ticker.last) : '—';
    });
  });

  // The backend's heartbeat counter, read every 10 s from its own route.
  const readBeat = async () => {
    try {
      const res = await ctx.fetch('/state');
      if (res.ok) beat.textContent = `backend heartbeat: ${((await res.json()) as { heartbeat: number }).heartbeat}`;
    } catch {
      // The next tick tries again.
    }
  };
  void readBeat();
  const timer = setInterval(readBeat, 10_000);

  return () => {
    clearInterval(timer);
    offTicker?.();
    offGroup();
    offConfig();
  };
}

/** Settings panel: the widget label, saved in the widget config. */
function mountSettings(el: HTMLElement, ctx: WidgetContext) {
  const label = h('label', undefined, 'Label');
  const input = h('input');
  input.type = 'text';
  input.placeholder = 'Example';
  input.value = (ctx.config().label as string) ?? '';
  input.addEventListener('change', () => ctx.setConfig({ label: input.value }));
  // A change from another tab shows here too, unless the user is typing.
  const offConfig = ctx.onConfig((config) => {
    if (document.activeElement !== input) input.value = (config.label as string) ?? '';
  });
  label.append(input);
  el.append(label);
  return () => {
    offConfig();
    el.replaceChildren();
  };
}

export default defineModule({
  id: 'example',
  widgets: [
    defineWidget({
      type: 'example.hello',
      title: 'Example Hello',
      description: "The group's ticker and the backend heartbeat",
      defaultSize: { width: 360, height: 220 },
      mount: mountHello,
      settings: mountSettings,
    }),
  ],
});
