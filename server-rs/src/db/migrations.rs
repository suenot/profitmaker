//! Applies the drizzle migrations of packages/server and records them the way drizzle does, so both
//! servers can open the same file.

use ring::digest::{SHA256, digest};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;

include!(concat!(env!("OUT_DIR"), "/migrations.rs"));

const JOURNAL: &str = include_str!(concat!(env!("OUT_DIR"), "/journal.json"));
const BREAKPOINT: &str = "--> statement-breakpoint";

#[derive(Deserialize)]
struct Journal {
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    tag: String,
    when: i64,
}

pub fn apply(connection: &mut Connection) -> rusqlite::Result<()> {
    let journal: Journal = serde_json::from_str(JOURNAL).expect("the embedded journal is valid");
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)",
    )?;
    let last: Option<i64> = tx
        .query_row("SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1", [], |row| row.get(0))
        .optional()?;
    for entry in journal.entries.iter().filter(|entry| last.is_none_or(|last| entry.when > last)) {
        let (_, sql) = FILES.iter().find(|(tag, _)| *tag == entry.tag).expect("every migration is embedded");
        for statement in sql.split(BREAKPOINT) {
            tx.execute_batch(statement)?;
        }
        tx.execute(
            "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?1, ?2)",
            params![hex(digest(&SHA256, sql.as_bytes()).as_ref()), entry.when],
        )?;
        tracing::info!("database: applied migration {}", entry.tag);
    }
    tx.commit()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_each_migration_once() {
        let mut connection = Connection::open_in_memory().unwrap();
        apply(&mut connection).unwrap();
        apply(&mut connection).unwrap();
        let count = |sql: &str| connection.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT count(*) FROM __drizzle_migrations"), FILES.len() as i64);
        assert_eq!(count("SELECT count(*) FROM users"), 0);
        assert_eq!(count("SELECT count(*) FROM __drizzle_migrations WHERE length(hash) = 64"), FILES.len() as i64);
    }
}
