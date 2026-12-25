//! Exchange accounts that this server keeps itself. The keys come and go sealed.

use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::time::now_us;

const COLUMNS: &str = "id, user_id, exchange, label, read_only, sealed, key_id, created_at_us";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Credential {
    pub id: String,
    pub user_id: String,
    pub exchange: String,
    pub label: Option<String>,
    pub read_only: bool,
    pub sealed: String,
    /// The master key that sealed it.
    pub key_id: String,
    pub created_at_us: i64,
}

impl Credential {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            user_id: row.get(1)?,
            exchange: row.get(2)?,
            label: row.get(3)?,
            read_only: row.get(4)?,
            sealed: row.get(5)?,
            key_id: row.get(6)?,
            created_at_us: row.get(7)?,
        })
    }
}

pub fn list(db: &Connection, user: &str) -> rusqlite::Result<Vec<Credential>> {
    db.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM exchange_credentials WHERE user_id = ?1 ORDER BY created_at_us, id"
    ))?
    .query_map([user], Credential::read)?
    .collect()
}

pub fn count(db: &Connection, user: &str) -> rusqlite::Result<i64> {
    db.prepare_cached("SELECT count(*) FROM exchange_credentials WHERE user_id = ?1")?
        .query_row([user], |row| row.get(0))
}

pub fn get(db: &Connection, user: &str, id: &str) -> rusqlite::Result<Option<Credential>> {
    db.prepare_cached(&format!("SELECT {COLUMNS} FROM exchange_credentials WHERE user_id = ?1 AND id = ?2"))?
        .query_row([user, id], Credential::read)
        .optional()
}

/// Accounts of all people that another master key sealed.
pub fn sealed_without(db: &Connection, key_id: &str) -> rusqlite::Result<Vec<Credential>> {
    db.prepare(&format!("SELECT {COLUMNS} FROM exchange_credentials WHERE key_id <> ?1"))?
        .query_map([key_id], Credential::read)?
        .collect()
}

pub fn insert(db: &Connection, row: &Credential) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO exchange_credentials
             (id, user_id, exchange, label, read_only, sealed, key_id, created_at_us, updated_at_us)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![row.id, row.user_id, row.exchange, row.label, row.read_only, row.sealed, row.key_id, row.created_at_us],
    )?;
    Ok(())
}

/// Writes what can change: the name, the access and the sealed keys.
pub fn update(db: &Connection, row: &Credential) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE exchange_credentials
         SET label = ?3, read_only = ?4, sealed = ?5, key_id = ?6, updated_at_us = ?7
         WHERE user_id = ?1 AND id = ?2",
        params![row.user_id, row.id, row.label, row.read_only, row.sealed, row.key_id, now_us()],
    )?;
    Ok(())
}

/// `false`: this person has no such account.
pub fn remove(db: &Connection, user: &str, id: &str) -> rusqlite::Result<bool> {
    Ok(db.execute("DELETE FROM exchange_credentials WHERE user_id = ?1 AND id = ?2", [user, id])? > 0)
}
