/**
 * The semver ranges a module manifest uses for `minTerminalApi`: comparators
 * (>=, >, <=, <, =), caret and tilde ranges, x-ranges, AND by space and OR by
 * ||. A range it cannot read does not match: the module is not loaded.
 */
type V = [number, number, number];

function parse(v: string): { v: V; wild: number } | null {
  const m = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-[0-9a-z.-]+)?$/i.exec(v.trim());
  if (!m) return null;
  const part = (s: string | undefined) => (s === undefined || s === 'x' || s === '*' ? null : Number(s));
  const parts = [Number(m[1]), part(m[2]), part(m[3])];
  const wild = parts.indexOf(null);
  return { v: parts.map((n) => n ?? 0) as V, wild: wild < 0 ? 3 : wild };
}

const cmp = (a: V, b: V) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function test(version: V, comparator: string): boolean {
  if (comparator === '*' || comparator === 'x' || comparator === '') return true;
  const op = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(comparator)!;
  const p = parse(op[2]!);
  if (!p) throw new Error('bad range');
  const c = cmp(version, p.v);
  switch (op[1]) {
    case '>=':
      return c >= 0;
    case '>':
      return c > 0;
    case '<=':
      return c <= 0;
    case '<':
      return c < 0;
    case '^': {
      const upper: V = p.v[0] > 0 || p.wild <= 1 ? [p.v[0] + 1, 0, 0] : p.v[1] > 0 || p.wild <= 2 ? [0, p.v[1] + 1, 0] : [0, 0, p.v[2] + 1];
      return c >= 0 && cmp(version, upper) < 0;
    }
    case '~': {
      const upper: V = p.wild <= 1 ? [p.v[0] + 1, 0, 0] : [p.v[0], p.v[1] + 1, 0];
      return c >= 0 && cmp(version, upper) < 0;
    }
    default: {
      // A bare version: an x-range when parts are missing.
      if (p.wild === 0) return true;
      if (p.wild === 1) return version[0] === p.v[0];
      if (p.wild === 2) return version[0] === p.v[0] && version[1] === p.v[1];
      return c === 0;
    }
  }
}

export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  if (!v) return false;
  try {
    return range.split('||').some((alt) =>
      alt
        .trim()
        .replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
        .split(/\s+/)
        .every((c) => test(v.v, c)),
    );
  } catch {
    return false;
  }
}
