//! Sessions of the people who sign in with an email. The table keeps a digest of each token: who
//! reads the database cannot sign in with it.

use rusqlite::{Connection, OptionalExtension, Result, params};
use uuid::Uuid;

use super::users::Person;
use crate::hash::{hex, sha256};
use crate::time::{DAY, MS, now_us};

const LIFETIME: i64 = 30 * DAY;

pub fn create(db: &Connection, user: &str, token: &str) -> Result<()> {
    let now = now_us();
    db.execute(
        "INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![Uuid::new_v4().to_string(), user, hex(&sha256(token)), (now + LIFETIME) / MS, now / MS],
    )?;
    Ok(())
}

/// Who signed in with this token; `None`: nobody, or too long ago.
pub fn person(db: &Connection, token: &str) -> Result<Option<Person>> {
    let Some([digest, plain]) = stored(token) else { return Ok(None) };
    db.prepare_cached(
        "SELECT users.id, users.email, users.name FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE sessions.token IN (?1, ?2) AND sessions.expires_at > ?3",
    )?
    .query_row(params![digest, plain, now_us() / MS], Person::read)
    .optional()
}

pub fn delete(db: &Connection, token: &str) -> Result<()> {
    if let Some(forms) = stored(token) {
        db.execute("DELETE FROM sessions WHERE token IN (?1, ?2)", forms)?;
    }
    Ok(())
}

pub fn delete_expired(db: &Connection) -> Result<usize> {
    db.execute("DELETE FROM sessions WHERE expires_at <= ?1", [now_us() / MS])
}

/// Every token is a UUID; anything else, a digest above all, is no token.
pub fn is_token(token: &str) -> bool {
    token.len() == 36 && Uuid::try_parse(token).is_ok()
}

/// How the table may hold a token: as its digest, or as it is in a row from before the digests.
fn stored(token: &str) -> Option<[String; 2]> {
    is_token(token).then(|| [hex(&sha256(token)), token.to_owned()])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrations, users};

    const TOKEN: &str = "0b9ff8a4-6f3c-4a56-9d2b-0a4c1c7f5e11";

    fn with_ann() -> (Connection, String) {
        let mut db = Connection::open_in_memory().unwrap();
        migrations::apply(&mut db).unwrap();
        let ann = users::register(&mut db, "ann@example.com", Some("Ann"), "x", TOKEN).unwrap().unwrap();
        (db, ann.id)
    }

    #[test]
    fn knows_a_person_by_the_token_only() {
        let (db, ann) = with_ann();
        assert_eq!(person(&db, TOKEN).unwrap().unwrap().id, ann);
        let kept: String = db.query_row("SELECT token FROM sessions", [], |row| row.get(0)).unwrap();
        assert_eq!(kept, hex(&sha256(TOKEN)));
        assert_eq!(person(&db, &kept).unwrap(), None);
        assert_eq!(person(&db, &Uuid::new_v4().to_string()).unwrap(), None);
        delete(&db, TOKEN).unwrap();
        assert_eq!(person(&db, TOKEN).unwrap(), None);
    }

    #[test]
    fn knows_a_token_kept_as_it_is() {
        let (db, ann) = with_ann();
        db.execute("UPDATE sessions SET token = ?1", [TOKEN]).unwrap();
        assert_eq!(person(&db, TOKEN).unwrap().unwrap().id, ann);
        delete(&db, TOKEN).unwrap();
        assert_eq!(person(&db, TOKEN).unwrap(), None);
    }

    #[test]
    fn forgets_an_old_session() {
        let (db, ann) = with_ann();
        db.execute("UPDATE sessions SET expires_at = ?1", [now_us() / MS]).unwrap();
        create(&db, &ann, &Uuid::new_v4().to_string()).unwrap();
        assert_eq!(person(&db, TOKEN).unwrap(), None);
        assert_eq!(delete_expired(&db).unwrap(), 1);
        assert_eq!(delete_expired(&db).unwrap(), 0);
    }
}
