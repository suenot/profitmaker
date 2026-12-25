use ring::rand::{SecureRandom, SystemRandom};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use crate::sso::Claims;
use crate::time::{MS, now_us};

/// The local id of the person behind an SSO identity. An account with the same email that no
/// identity owns yet is taken over; without one a new account is made.
/// `None`: the email belongs to another identity.
pub fn resolve_sso(connection: &mut Connection, claims: &Claims) -> rusqlite::Result<Option<String>> {
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let bound =
        tx.query_row("SELECT id FROM users WHERE sso_user_id = ?1", [&claims.user_id], |row| row.get(0)).optional()?;
    if bound.is_some() {
        return Ok(bound);
    }
    let by_email: Option<(String, Option<String>)> = tx
        .query_row("SELECT id, sso_user_id FROM users WHERE email = ?1", [&claims.email], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()?;
    // The schema keeps these two times in milliseconds.
    let now_ms = now_us() / MS;
    let id = match by_email {
        Some((_, Some(_))) => return Ok(None),
        Some((id, None)) => {
            tx.execute(
                "UPDATE users SET sso_user_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![claims.user_id, now_ms, id],
            )?;
            id
        }
        None => create(&tx, &claims.email, claims.username.as_deref(), Some(&claims.user_id))?,
    };
    tx.commit()?;
    Ok(Some(id))
}

/// The account that the access token of the server acts as. Nobody signs in to it.
pub fn bootstrap(connection: &mut Connection) -> rusqlite::Result<String> {
    const EMAIL: &str = "default@local";
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let known = tx.query_row("SELECT id FROM users WHERE email = ?1", [EMAIL], |row| row.get(0)).optional()?;
    let id = match known {
        Some(id) => id,
        None => create(&tx, EMAIL, Some("Default"), None)?,
    };
    tx.commit()?;
    Ok(id)
}

fn create(db: &Connection, email: &str, name: Option<&str>, sso_id: Option<&str>) -> rusqlite::Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO users (id, email, password_hash, name, sso_user_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![id, email, unusable_password_hash(), name, sso_id, now_us() / MS],
    )?;
    Ok(id)
}

/// A well-formed bcrypt hash of no known password: such an account signs in through SSO only.
fn unusable_password_hash() -> String {
    const ALPHABET: &[u8; 64] = b"./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut random = [0u8; 53];
    SystemRandom::new().fill(&mut random).expect("the system has randomness");
    let tail = random.iter().map(|byte| char::from(ALPHABET[usize::from(byte % 64)]));
    "$2b$12$".chars().chain(tail).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations;

    fn claims(user_id: &str, email: &str) -> Claims {
        Claims { user_id: user_id.into(), email: email.into(), username: None }
    }

    #[test]
    fn the_access_token_has_one_account() {
        let mut db = Connection::open_in_memory().unwrap();
        migrations::apply(&mut db).unwrap();
        let id = bootstrap(&mut db).unwrap();
        assert_eq!(bootstrap(&mut db).unwrap(), id);
    }

    #[test]
    fn binds_an_identity_to_one_account() {
        let mut db = Connection::open_in_memory().unwrap();
        migrations::apply(&mut db).unwrap();
        let alice = resolve_sso(&mut db, &claims("sso-1", "alice@example.com")).unwrap().unwrap();
        assert_eq!(resolve_sso(&mut db, &claims("sso-1", "new@example.com")).unwrap(), Some(alice.clone()));
        assert_eq!(resolve_sso(&mut db, &claims("sso-2", "alice@example.com")).unwrap(), None);
        assert_ne!(resolve_sso(&mut db, &claims("sso-2", "bob@example.com")).unwrap(), Some(alice));
    }

    #[test]
    fn takes_over_an_account_without_an_identity() {
        let mut db = Connection::open_in_memory().unwrap();
        migrations::apply(&mut db).unwrap();
        db.execute(
            "INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES ('old', 'a@example.com', 'x', 1, 1)",
            [],
        )
        .unwrap();
        assert_eq!(resolve_sso(&mut db, &claims("sso-1", "a@example.com")).unwrap().as_deref(), Some("old"));
        assert_eq!(resolve_sso(&mut db, &claims("sso-2", "a@example.com")).unwrap(), None);
    }

    #[test]
    fn makes_a_well_formed_hash() {
        let hash = unusable_password_hash();
        assert_eq!(hash.len(), 60);
        assert_ne!(hash, unusable_password_hash());
    }
}
