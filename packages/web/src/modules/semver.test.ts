import { describe, expect, it } from 'vitest';
import { satisfies } from './semver';

describe('satisfies', () => {
  it('reads the ranges manifests use', () => {
    expect(satisfies('2.0.0', '>=2.0.0')).toBe(true);
    expect(satisfies('2.0.0', '>=1.0.0')).toBe(true);
    expect(satisfies('2.0.0', '>=1.0.0 <2.0.0')).toBe(false);
    expect(satisfies('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfies('2.3.1', '^2.0.0')).toBe(true);
    expect(satisfies('2.3.1', '~2.3.0')).toBe(true);
    expect(satisfies('2.4.0', '~2.3.0')).toBe(false);
    expect(satisfies('2.0.0', '2.x')).toBe(true);
    expect(satisfies('2.0.0', '1.x || >=2')).toBe(true);
    expect(satisfies('0.3.1', '^0.3.0')).toBe(true);
    expect(satisfies('0.4.0', '^0.3.0')).toBe(false);
    expect(satisfies('2.0.0', '*')).toBe(true);
  });

  it('fails closed on a range it cannot read, anywhere in it', () => {
    expect(satisfies('2.0.0', 'latest')).toBe(false);
    expect(satisfies('2.0.0', '>= two')).toBe(false);
    expect(satisfies('2.0.0', '>=2.0.0 || garbage')).toBe(false);
    expect(satisfies('2.0.0', 'garbage || >=2.0.0')).toBe(false);
    expect(satisfies('2.0.0', '<=2.0.0-rc.1')).toBe(false);
    expect(satisfies('2.0.0', '2.X')).toBe(true);
  });
});
