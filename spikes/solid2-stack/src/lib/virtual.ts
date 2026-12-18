import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
} from '@tanstack/virtual-core';
import { createEffect, createMemo, createSignal, onSettled } from 'solid-js';

export interface VirtualizerOptions {
  /** Read through a getter so a changing count re-measures. */
  readonly count: number;
  estimateSize: (index: number) => number;
  overscan?: number;
}

export interface VirtualizerApi {
  items: () => VirtualItem[];
  totalSize: () => number;
  setScrollElement: (el: HTMLElement) => void;
  scrollToIndex: (index: number) => void;
}

/** Solid 2 binding for @tanstack/virtual-core: one tick signal mirrors the instance's onChange. */
export function createVirtualizer(options: VirtualizerOptions): VirtualizerApi {
  let scrollElement: HTMLElement | null = null;
  const [tick, setTick] = createSignal(0);
  const instance = new Virtualizer<HTMLElement, Element>({
    count: options.count,
    getScrollElement: () => scrollElement,
    estimateSize: options.estimateSize,
    overscan: options.overscan ?? 8,
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: () => setTick((n) => n + 1),
  });

  createEffect(
    () => options.count,
    (count) => {
      instance.setOptions({ ...instance.options, count });
      instance._willUpdate();
      setTick((n) => n + 1);
    },
    { defer: true },
  );

  onSettled(() => {
    const cleanup = instance._didMount();
    instance._willUpdate();
    setTick((n) => n + 1);
    return cleanup;
  });

  const items = createMemo(() => {
    tick();
    return instance.getVirtualItems();
  });
  const totalSize = createMemo(() => {
    tick();
    return instance.getTotalSize();
  });

  return {
    items,
    totalSize,
    setScrollElement: (el) => {
      scrollElement = el;
    },
    scrollToIndex: (index) => instance.scrollToIndex(index),
  };
}
