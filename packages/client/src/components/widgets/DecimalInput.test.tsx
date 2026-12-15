// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DecimalInput } from './DecimalInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const seen: Array<number | undefined> = [];
let setExternal: (n: number | undefined) => void = () => {};

function Harness({ step }: { step?: number }) {
  const [value, setValue] = useState<number | undefined>(undefined);
  setExternal = setValue;
  return (
    <DecimalInput
      value={value}
      step={step}
      onValue={(n) => {
        seen.push(n);
        setValue(n);
      }}
    />
  );
}

function input(): HTMLInputElement {
  return host.querySelector('input') as HTMLInputElement;
}

/** Type like a user: React listens for input events and reads the native value. */
function type(text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  seen.length = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('DecimalInput (#77)', () => {
  it('keeps leading zeros and the separator while typing 0.05', () => {
    act(() => root.render(<Harness />));
    for (const s of ['0', '0.', '0.0', '0.05']) {
      type(s);
      expect(input().value).toBe(s);
    }
    expect(seen).toEqual([0, 0, 0, 0.05]);
  });

  it('accepts a comma separator and rejects letters', () => {
    act(() => root.render(<Harness />));
    type('1,5');
    expect(input().value).toBe('1,5');
    expect(seen.at(-1)).toBe(1.5);
    type('1,5x');
    expect(input().value).toBe('1,5');
  });

  it('follows a value set from outside in plain notation', () => {
    act(() => root.render(<Harness />));
    type('0.5');
    act(() => setExternal(0.00000001));
    expect(input().value).toBe('0.00000001');
    act(() => setExternal(undefined));
    expect(input().value).toBe('');
  });

  it('steps with arrow keys on the step grid', () => {
    act(() => root.render(<Harness step={0.1} />));
    type('0.2');
    act(() => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(input().value).toBe('0.3');
    expect(seen.at(-1)).toBe(0.3);
  });
});
