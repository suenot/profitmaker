//! Sign-ins kept for conditional orders, so that the server can use an account when the price comes.
//!
//! A sign-in is kept only while an order of its person needs it, and only in memory.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::contract::TsUs;
use crate::secret::Secret;
use crate::sso;
use crate::time::{SECOND, now_us};

/// A sign-in this close to its end may be over when the request arrives.
const MARGIN: TsUs = 5 * SECOND;

/// A sign-in, and when it ends.
struct SignIn {
    token: Secret,
    until_us: TsUs,
}

#[derive(Default)]
struct Person {
    /// How many orders need the sign-in.
    orders: usize,
    sign_in: Option<SignIn>,
}

/// The sign-ins by the id of their person at auth.marketmaker.cc.
#[derive(Default)]
pub struct HeldSignIns {
    people: Mutex<HashMap<String, Person>>,
}

impl HeldSignIns {
    /// Sign-ins of this person are kept from now on, until the last hold is dropped.
    pub fn hold(self: &Arc<Self>, user_id: &str) -> Hold {
        self.people().entry(user_id.to_owned()).or_default().orders += 1;
        Hold { held: Arc::clone(self), user_id: user_id.to_owned() }
    }

    /// Takes a sign-in that was just checked. The one that lasts longest is kept.
    pub fn offer(&self, user_id: &str, token: &Secret) {
        let mut people = self.people();
        let Some(person) = people.get_mut(user_id) else { return };
        let Some(until_us) = sso::ends_at(token.expose()).filter(|until| *until > now_us()) else { return };
        if person.sign_in.as_ref().is_none_or(|kept| kept.until_us < until_us) {
            person.sign_in = Some(SignIn { token: token.clone(), until_us });
        }
    }

    pub fn token(&self, user_id: &str) -> Option<Secret> {
        let people = self.people();
        let sign_in = people.get(user_id)?.sign_in.as_ref()?;
        (sign_in.until_us - MARGIN > now_us()).then(|| sign_in.token.clone())
    }

    /// When the kept sign-in ends.
    pub fn until(&self, user_id: &str) -> Option<TsUs> {
        Some(self.people().get(user_id)?.sign_in.as_ref()?.until_us)
    }

    /// The key service did not accept this sign-in.
    pub fn refused(&self, user_id: &str, token: &Secret) {
        if let Some(person) = self.people().get_mut(user_id)
            && person.sign_in.as_ref().is_some_and(|kept| kept.token == *token)
        {
            person.sign_in = None;
        }
    }

    fn people(&self) -> MutexGuard<'_, HashMap<String, Person>> {
        self.people.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// An order that needs the sign-in of its person.
pub struct Hold {
    held: Arc<HeldSignIns>,
    user_id: String,
}

impl Drop for Hold {
    fn drop(&mut self) {
        let mut people = self.held.people();
        if let Some(person) = people.get_mut(&self.user_id) {
            person.orders -= 1;
            if person.orders == 0 {
                people.remove(&self.user_id);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use base64::Engine;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;

    use super::*;
    use crate::time::HOUR;

    /// A sign-in that ends at this time.
    fn sign_in(until_us: TsUs) -> Secret {
        let payload = format!(r#"{{"sub":"person","exp":{}}}"#, until_us / SECOND);
        format!("head.{}.signature", URL_SAFE_NO_PAD.encode(payload)).into()
    }

    #[test]
    fn a_sign_in_is_kept_only_while_an_order_needs_it() {
        let held = Arc::new(HeldSignIns::default());
        let token = sign_in(now_us() + HOUR);
        held.offer("person", &token);
        assert_eq!(held.token("person"), None);

        let (first, second) = (held.hold("person"), held.hold("person"));
        held.offer("person", &token);
        assert_eq!((held.token("person"), held.token("another")), (Some(token.clone()), None));
        drop(first);
        assert_eq!(held.token("person"), Some(token));
        drop(second);
        assert_eq!((held.token("person"), held.until("person")), (None, None));
    }

    #[test]
    fn the_sign_in_that_lasts_longest_is_kept_until_it_is_refused() {
        let held = Arc::new(HeldSignIns::default());
        let _hold = held.hold("person");
        let now = now_us();
        let [over, short, long] = [now - HOUR, now + HOUR, now + 2 * HOUR].map(sign_in);
        held.offer("person", &over);
        held.offer("person", &"not-a-sign-in".into());
        assert_eq!(held.until("person"), None);
        held.offer("person", &long);
        held.offer("person", &short);
        assert_eq!(held.token("person").as_ref(), Some(&long));
        held.refused("person", &short);
        assert_eq!(held.token("person").as_ref(), Some(&long));
        held.refused("person", &long);
        assert_eq!(held.token("person"), None);
    }

    #[test]
    fn a_sign_in_at_its_end_is_not_used() {
        let held = Arc::new(HeldSignIns::default());
        let _hold = held.hold("person");
        held.offer("person", &sign_in(now_us() + 3 * SECOND));
        assert!(held.until("person").is_some() && held.token("person").is_none());
    }
}
