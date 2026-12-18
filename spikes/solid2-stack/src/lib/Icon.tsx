import { For } from 'solid-js';
import { dynamic } from '@solidjs/web';
import type { IconNode } from 'lucide';

export interface IconProps {
  icon: IconNode;
  size?: number;
  class?: string;
  /** Accessible name; without it the icon is decorative. */
  label?: string;
}

/** Renders a framework-free lucide icon node as inline SVG. */
export function Icon(props: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class}
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : 'true'}
    >
      <For each={props.icon}>
        {(node) => {
          const Tag = dynamic(() => node[0]);
          return <Tag {...(node[1] as Record<string, string>)} />;
        }}
      </For>
    </svg>
  );
}
