//! Repeatable noise: every number of the demo market is a hash of the seed, a key and a time.

const TWO_32: f64 = 4_294_967_296.0;

/// FNV-1a over UTF-16 code units, as the TypeScript generator does it.
pub fn fnv1a(text: &str) -> u32 {
    text.encode_utf16().fold(0x811c_9dc5, |h, unit| (h ^ u32::from(unit)).wrapping_mul(0x0100_0193))
}

fn combine(h: u32, word: u32) -> u32 {
    let k = word.wrapping_mul(0xcc9e_2d51).rotate_left(15).wrapping_mul(0x1b87_3593);
    (h ^ k).rotate_left(13).wrapping_mul(5).wrapping_add(0xe654_6b64)
}

/// MurmurHash3 of the parts, each taken as 64 bits.
pub fn hash32(seed: u32, parts: [i64; 4]) -> u32 {
    let mut h = seed;
    for part in parts {
        h = combine(h, part as u32);
        h = combine(h, (part >> 32) as u32);
    }
    h ^= 32;
    h = (h ^ (h >> 16)).wrapping_mul(0x85eb_ca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2_ae35);
    h ^ (h >> 16)
}

/// A number from 0 (included) to 1 (excluded).
pub fn unit(seed: u32, parts: [i64; 4]) -> f64 {
    f64::from(hash32(seed, parts)) / TWO_32
}

/// Smooth noise between -1 and 1 that turns once in about a period.
pub fn value_noise(seed: u32, key: i64, period_us: i64, t_us: i64) -> f64 {
    let i = t_us.div_euclid(period_us);
    let f = t_us.rem_euclid(period_us) as f64 / period_us as f64;
    let s = f * f * (3.0 - 2.0 * f);
    let a = 2.0 * unit(seed, [key, 99, i, 0]) - 1.0;
    let b = 2.0 * unit(seed, [key, 99, i + 1, 0]) - 1.0;
    a + (b - a) * s
}
