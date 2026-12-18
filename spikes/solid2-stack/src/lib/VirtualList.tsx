import { For } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { createVirtualizer } from './virtual';

export interface VirtualListProps<T> {
  items: readonly T[];
  rowHeight: number;
  class?: string;
  children: (item: T, index: number) => JSX.Element;
}

export function VirtualList<T>(props: VirtualListProps<T>) {
  const v = createVirtualizer({
    get count() {
      return props.items.length;
    },
    estimateSize: () => props.rowHeight,
  });
  return (
    <div ref={v.setScrollElement} class={['overflow-auto', props.class]} style={{ contain: 'strict' }} data-testid="vlist">
      <div style={{ position: 'relative', width: '100%', height: `${v.totalSize()}px` }}>
        <For each={v.items()}>
          {(row) => (
            <div
              data-index={row.index}
              style={{
                position: 'absolute',
                top: '0',
                left: '0',
                width: '100%',
                height: `${row.size}px`,
                transform: `translateY(${row.start}px)`,
              }}
            >
              {props.children(props.items[row.index] as T, row.index)}
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
