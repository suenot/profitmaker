//! The server's data in one SQLite file, with the schema and migrations of packages/server.

mod migrations;
pub mod sessions;
pub mod state;
pub mod users;
mod workspace;

use std::fs::DirBuilder;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use rusqlite::Connection;

use crate::config::Database;
use crate::contract::{ApiError, ErrorCode};

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone)]
pub struct Db {
    connection: Arc<Mutex<Connection>>,
}

impl Db {
    /// Opens the file, creates it if needed, and brings its schema up to date.
    pub fn open(database: &Database) -> Result<Self, String> {
        let mut connection = match database {
            Database::Memory => Connection::open_in_memory(),
            Database::File(path) => {
                create_folder(path)
                    .map_err(|error| format!("cannot create the folder of {}: {error}", path.display()))?;
                Connection::open(path)
            }
        }
        .and_then(|connection| {
            connection.busy_timeout(BUSY_TIMEOUT)?;
            connection.pragma_update(None, "journal_mode", "WAL")?;
            connection.pragma_update(None, "foreign_keys", "ON")?;
            Ok(connection)
        })
        .map_err(|error| format!("cannot open the database: {error}"))?;
        migrations::apply(&mut connection).map_err(|error| format!("cannot migrate the database: {error}"))?;
        Ok(Self { connection: Arc::new(Mutex::new(connection)) })
    }

    /// Runs one piece of work on the database, off the threads that serve requests.
    pub async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T, ApiError> {
        let connection = Arc::clone(&self.connection);
        let done = tokio::task::spawn_blocking(move || {
            work(&mut connection.lock().unwrap_or_else(PoisonError::into_inner)).map_err(|error| error.to_string())
        });
        done.await.unwrap_or_else(|error| Err(error.to_string())).map_err(|error| {
            tracing::error!("database: {error}");
            ApiError::new(ErrorCode::Internal)
        })
    }

    pub async fn is_up(&self) -> bool {
        self.run(|connection| connection.query_row("SELECT 1", [], |_| Ok(()))).await.is_ok()
    }
}

/// The folder holds private data: only its owner may enter.
fn create_folder(file: &Path) -> std::io::Result<()> {
    let Some(folder) = file.parent().filter(|folder| !folder.as_os_str().is_empty()) else { return Ok(()) };
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder)
}
