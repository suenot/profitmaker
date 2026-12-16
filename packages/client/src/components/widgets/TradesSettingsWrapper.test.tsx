// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import TradesSettingsWrapper from './TradesSettingsWrapper';
import { defaultTradesFilters, useTradesWidgetsStore } from '../../store/tradesWidgetStore';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const W = 'trades-78';
const widget = () => useTradesWidgetsStore.getState().getWidget(W);

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function inputAfterLabel(text: string): HTMLInputElement {
  const label = [...container.querySelectorAll('label')].find(l => l.textContent === text);
  if (!label) throw new Error('no label ' + text);
  const input = label.parentElement!.querySelector('input');
  if (!input) throw new Error('no input for ' + text);
  return input;
}

beforeEach(() => {
  useTradesWidgetsStore.setState({ widgets: {} });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('TradesSettingsWrapper drawer writes what the tape reads (#78)', () => {
  it('stores filters, sort order and auto-scroll, and resets them', async () => {
    await act(async () => { root.render(<TradesSettingsWrapper widgetId={W} />); });

    await act(async () => { typeInto(inputAfterLabel('Min. price'), '100'); });
    await act(async () => { typeInto(inputAfterLabel('Max. volume'), '2.5'); });
    expect(widget().filters).toEqual({ ...defaultTradesFilters, minPrice: '100', maxAmount: '2.5' });
    expect(inputAfterLabel('Min. price').value).toBe('100');

    const orderButton = container.querySelector('button[aria-label="Descending order"]') as HTMLButtonElement;
    expect(orderButton).toBeTruthy();
    await act(async () => { orderButton.click(); });
    expect(widget().sortOrder).toBe('asc');

    const autoScroll = container.querySelector('#auto-scroll') as HTMLButtonElement;
    await act(async () => { autoScroll.click(); });
    expect(widget().autoScroll).toBe(false);

    const reset = [...container.querySelectorAll('button')].find(b => b.textContent === 'Reset to Default')!;
    await act(async () => { reset.click(); });
    expect(widget().filters).toEqual(defaultTradesFilters);
    expect(widget().sortOrder).toBe('desc');
    expect(widget().autoScroll).toBe(true);
  });

  it('no longer shows the "Show last" field that nothing read', async () => {
    await act(async () => { root.render(<TradesSettingsWrapper widgetId={W} />); });
    expect(container.textContent).not.toContain('Show last');
  });
});
