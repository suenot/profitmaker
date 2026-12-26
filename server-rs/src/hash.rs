use ring::digest::{SHA256, digest};
use subtle::ConstantTimeEq;

pub type Sha256 = [u8; 32];

pub fn sha256(text: &str) -> Sha256 {
    digest(&SHA256, text.as_bytes()).as_ref().try_into().expect("SHA-256 has 32 bytes")
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Compares digests in constant time: neither the length nor a common start shows.
pub fn same_secret(expected: &str, given: &str) -> bool {
    sha256(expected).ct_eq(&sha256(given)).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn digests_in_hex() {
        assert_eq!(hex(&sha256("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
