//! Text sealed with a key of the server, in the format of packages/server: both open it.

use std::collections::HashMap;

use base64::alphabet::STANDARD;
use base64::engine::general_purpose::{NO_PAD, URL_SAFE_NO_PAD};
use base64::engine::{Engine, GeneralPurpose};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::digest::{SHA256, digest};
use ring::rand::{SecureRandom, SystemRandom};

use crate::hash::hex;

const VERSION: &str = "v1";
const MASTER_KEY: &str = "KEYS_MASTER_KEY";
const PREVIOUS_MASTER_KEY: &str = "KEYS_MASTER_KEY_PREVIOUS";

/// 32 bytes fill 43 characters and leave two bits over; whoever wrote the key may have set them.
const LENIENT: GeneralPurpose = GeneralPurpose::new(&STANDARD, NO_PAD.with_decode_allow_trailing_bits(true));

#[derive(Clone, Debug)]
pub struct SealingKey {
    id: String,
    key: LessSafeKey,
}

impl SealingKey {
    /// The error names the setting and never repeats its value.
    fn read(name: &str, value: &str) -> Result<Self, String> {
        let refused =
            || format!("{name} must be 32 random bytes in hex or base64, for example from: openssl rand -hex 32");
        let raw = key_bytes(value.trim()).ok_or_else(refused)?;
        let key = UnboundKey::new(&AES_256_GCM, &raw).map_err(|_| refused())?;
        let id = digest(&SHA256, &[b"keys-master-key:".as_slice(), &raw].concat());
        Ok(Self { id: hex(&id.as_ref()[..8]), key: LessSafeKey::new(key) })
    }

    /// Tells which key sealed a text, and nothing about the key.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// The text opens only for the same owner and the same name.
    pub fn seal(&self, owner: &str, name: &str, text: &str) -> String {
        let mut nonce = [0u8; NONCE_LEN];
        SystemRandom::new().fill(&mut nonce).expect("the system has randomness");
        let mut body = text.as_bytes().to_vec();
        self.key
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), bound_to(owner, name), &mut body)
            .expect("a short text can be sealed");
        format!("{VERSION}.{}.{}", URL_SAFE_NO_PAD.encode(nonce), URL_SAFE_NO_PAD.encode(body))
    }

    /// `None`: another key, another owner, another name, or a damaged text.
    pub fn open(&self, owner: &str, name: &str, sealed: &str) -> Option<String> {
        let mut parts = sealed.split('.');
        let (Some(VERSION), Some(nonce), Some(body), None) = (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return None;
        };
        let nonce = Nonce::try_assume_unique_for_key(&URL_SAFE_NO_PAD.decode(nonce).ok()?).ok()?;
        let mut body = URL_SAFE_NO_PAD.decode(body).ok()?;
        let text = self.key.open_in_place(nonce, bound_to(owner, name), &mut body).ok()?;
        std::str::from_utf8(text).ok().map(str::to_owned)
    }
}

fn bound_to(owner: &str, name: &str) -> Aad<String> {
    Aad::from(format!("{owner}:{name}"))
}

fn key_bytes(value: &str) -> Option<[u8; 32]> {
    if value.len() == 64 {
        let mut raw = [0u8; 32];
        for (byte, pair) in raw.iter_mut().zip(value.as_bytes().chunks(2)) {
            let digit = |at: usize| char::from(pair[at]).to_digit(16);
            *byte = u8::try_from(digit(0)? * 16 + digit(1)?).ok()?;
        }
        return Some(raw);
    }
    let value = value.strip_suffix('=').unwrap_or(value).replace('-', "+").replace('_', "/");
    LENIENT.decode(value).ok()?.try_into().ok()
}

/// The keys of the server that seal the exchange accounts in its database.
#[derive(Clone, Debug)]
pub struct MasterKeys {
    current: SealingKey,
    previous: Option<SealingKey>,
}

impl MasterKeys {
    pub fn read(vars: &HashMap<String, String>) -> Result<Option<Self>, String> {
        let key = |name: &str| {
            let value = vars.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
            value.map(|value| SealingKey::read(name, value)).transpose()
        };
        match (key(MASTER_KEY)?, key(PREVIOUS_MASTER_KEY)?) {
            (Some(current), previous) => {
                let previous = previous.filter(|previous| previous.id != current.id);
                Ok(Some(Self { current, previous }))
            }
            (None, Some(_)) => Err(format!("{PREVIOUS_MASTER_KEY} is set without {MASTER_KEY}")),
            (None, None) => Ok(None),
        }
    }

    pub fn current(&self) -> &SealingKey {
        &self.current
    }

    pub fn has_previous(&self) -> bool {
        self.previous.is_some()
    }

    pub fn by_id(&self, id: &str) -> Option<&SealingKey> {
        [Some(&self.current), self.previous.as_ref()].into_iter().flatten().find(|key| key.id == id)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    pub const OLD_KEY: &str = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";

    pub fn master(current: &str, previous: Option<&str>) -> Result<Option<MasterKeys>, String> {
        let pairs = [(MASTER_KEY, Some(current)), (PREVIOUS_MASTER_KEY, previous)];
        let vars = pairs.into_iter().filter_map(|(name, value)| Some((name.to_owned(), value?.to_owned())));
        MasterKeys::read(&vars.collect())
    }

    #[test]
    fn opens_only_what_was_sealed_for_the_same_owner_and_name() {
        let keys = master(KEY, Some(OLD_KEY)).unwrap().unwrap();
        let sealed = keys.current().seal("user", "name", "the text");
        assert_eq!(keys.current().open("user", "name", &sealed).as_deref(), Some("the text"));
        assert_eq!(keys.current().open("other", "name", &sealed), None);
        assert_eq!(keys.current().open("user", "other", &sealed), None);
        assert_eq!(keys.previous.as_ref().unwrap().open("user", "name", &sealed), None);
        assert_ne!(sealed, keys.current().seal("user", "name", "the text"));
        for damaged in ["", "v1", "v1.AAAA.AAAA", "v2.a.b", &sealed[..sealed.len() - 2], &format!("{sealed}.x")] {
            assert_eq!(keys.current().open("user", "name", damaged), None, "{damaged}");
        }
    }

    #[test]
    fn a_key_is_hex_or_base64_and_has_the_same_id_in_both() {
        let id = |value: &str| master(value, None).map(|keys| keys.unwrap().current.id);
        let hex = id(KEY).unwrap();
        assert_eq!(hex.len(), 16);
        assert_eq!(id(&KEY.to_uppercase()).unwrap(), hex);
        for base64 in [
            "ABEiM0RVZneImaq7zN3u/wARIjNEVWZ3iJmqu8zd7v8=",
            "ABEiM0RVZneImaq7zN3u/wARIjNEVWZ3iJmqu8zd7v8",
            " ABEiM0RVZneImaq7zN3u_wARIjNEVWZ3iJmqu8zd7v8= ",
            // The two bits left over are set.
            "ABEiM0RVZneImaq7zN3u/wARIjNEVWZ3iJmqu8zd7v9=",
        ] {
            assert_eq!(id(base64).unwrap(), hex, "{base64}");
        }
        let error = id("not-a-key-at-all").unwrap_err();
        assert!(error.starts_with("KEYS_MASTER_KEY must be 32 random bytes") && !error.contains("not-a-key"));
    }

    #[test]
    fn the_previous_key_needs_a_current_one() {
        assert_eq!(master("", Some(KEY)).unwrap_err(), "KEYS_MASTER_KEY_PREVIOUS is set without KEYS_MASTER_KEY");
        assert!(master(" ", None).unwrap().is_none());
        assert!(!master(KEY, Some(&KEY.to_uppercase())).unwrap().unwrap().has_previous());
        let keys = master(KEY, Some(OLD_KEY)).unwrap().unwrap();
        let previous = keys.previous.as_ref().unwrap().id();
        assert_eq!(keys.by_id(previous).unwrap().id(), previous);
        assert!(keys.by_id("0000000000000000").is_none());
        assert!(!format!("{keys:?}").contains("00112233"));
    }
}
