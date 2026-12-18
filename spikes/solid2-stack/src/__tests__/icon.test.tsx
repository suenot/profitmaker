import { describe, expect, it } from 'vitest';
import { render } from '@solidjs/testing-library';
import { Activity } from 'lucide';
import { Icon } from '../lib/Icon';

const SVG_NS = 'http://www.w3.org/2000/svg';

describe('Icon', () => {
  it('renders lucide nodes in the SVG namespace', () => {
    const { container } = render(() => <Icon icon={Activity} label="activity" />);
    const svg = container.querySelector('svg');
    expect(svg?.namespaceURI).toBe(SVG_NS);
    expect(svg?.children.length).toBe(Activity.length);
    for (const child of Array.from(svg?.children ?? [])) expect(child.namespaceURI).toBe(SVG_NS);
    expect(svg?.getAttribute('aria-label')).toBe('activity');
  });
});
