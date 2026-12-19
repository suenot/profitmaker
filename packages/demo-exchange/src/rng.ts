/**
 * Stateless hashing. Every invented number is a pure function of the seed and
 * a few integers (series, time bucket, index), so the same inputs give the same
 * output on every run and in every runtime. No Math.random, no global state.
 */

const TWO_32 = 4294967296;

/** FNV-1a, 32 bit. Turns a name (symbol, currency, exchange id) into a number. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** murmur3 fmix32 finalizer: spreads every input bit over the output. */
function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** murmur3 block step. */
function combine(h: number, word: number): number {
  let k = Math.imul(word, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  k = Math.imul(k, 0x1b873593);
  h ^= k;
  h = (h << 13) | (h >>> 19);
  return (Math.imul(h, 5) + 0xe6546b64) | 0;
}

/**
 * Hash a seed and integer parts to a uint32. Parts may be any safe integer,
 * negative or above 2^32: each one is fed as its low and high 32-bit words.
 */
export function hash32(seed: number, a: number, b = 0, c = 0, d = 0): number {
  let h = seed | 0;
  h = combine(h, a >>> 0);
  h = combine(h, Math.floor(a / TWO_32) >>> 0);
  h = combine(h, b >>> 0);
  h = combine(h, Math.floor(b / TWO_32) >>> 0);
  h = combine(h, c >>> 0);
  h = combine(h, Math.floor(c / TWO_32) >>> 0);
  h = combine(h, d >>> 0);
  h = combine(h, Math.floor(d / TWO_32) >>> 0);
  return fmix32(h ^ 32);
}

/** Uniform number in [0, 1) from the same inputs as hash32. */
export function unit(seed: number, a: number, b = 0, c = 0, d = 0): number {
  return hash32(seed, a, b, c, d) / TWO_32;
}
