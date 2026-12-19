use sha2::{Digest, Sha384};
use sqlx::SqlitePool;
use sqlx::migrate::{Migrate, MigrateError, Migrator};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use std::borrow::Cow;
use std::str::FromStr;
use std::time::Duration;

use crate::error::CoreError;

static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

async fn run_migrations(pool: &SqlitePool) -> Result<(), MigrateError> {
    let mut connection = pool.acquire().await?;
    match MIGRATOR.run_direct(&mut *connection).await {
        Err(MigrateError::VersionMismatch(_)) => (),
        result => return result,
    }

    // Older checkouts could embed migrations with CRLF. Match only checksums
    // produced by changing line endings, and leave the stored history intact.
    let applied = connection.list_applied_migrations().await?;
    let mut migrations = MIGRATOR.migrations.to_vec();
    for migration in &mut migrations {
        let Some(record) = applied
            .iter()
            .find(|record| record.version == migration.version)
        else {
            continue;
        };
        if migration.checksum == record.checksum {
            continue;
        }
        let lf = migration.sql.replace("\r\n", "\n");
        let crlf = lf.replace('\n', "\r\n");
        if [lf, crlf]
            .iter()
            .any(|sql| &Sha384::digest(sql.as_bytes())[..] == record.checksum.as_ref())
        {
            migration.checksum = record.checksum.clone();
        }
    }
    let compatible = Migrator {
        migrations: Cow::Owned(migrations),
        ..Migrator::DEFAULT
    };
    compatible.run_direct(&mut *connection).await
}

pub async fn init_pool(database_url: &str) -> Result<SqlitePool, CoreError> {
    let options = SqliteConnectOptions::from_str(database_url)?
        .create_if_missing(true)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5))
        .journal_mode(SqliteJournalMode::Wal);

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await?;
    run_migrations(&pool).await?;
    Ok(pool)
}

/// In-memory pool for tests. Single connection because :memory: databases
/// are per-connection — a second connection would see an empty database.
///
pub async fn init_memory_pool() -> Result<SqlitePool, CoreError> {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await?;

    run_migrations(&pool).await?;

    Ok(pool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::migrate::Migration;

    #[tokio::test]
    async fn accepts_line_ending_only_checksums_and_keeps_applied_history() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let mut connection = pool.acquire().await.unwrap();
        connection.ensure_migrations_table().await.unwrap();
        let first = MIGRATOR.iter().next().unwrap();
        let lf = first.sql.replace("\r\n", "\n");
        let alternate = if first.sql == lf {
            lf.replace('\n', "\r\n")
        } else {
            lf
        };
        let alternate = Migration::new(
            first.version,
            first.description.clone(),
            first.migration_type,
            alternate.into(),
            first.no_tx,
        );
        assert_ne!(alternate.checksum, first.checksum);
        connection.apply(&alternate).await.unwrap();
        drop(connection);
        sqlx::query("INSERT INTO notebooks (id, name) VALUES ('existing', 'Existing notebook')")
            .execute(&pool)
            .await
            .unwrap();

        assert!(matches!(
            MIGRATOR.run(&pool).await,
            Err(MigrateError::VersionMismatch(version)) if version == first.version
        ));
        run_migrations(&pool).await.unwrap();
        let notebook: String =
            sqlx::query_scalar("SELECT name FROM notebooks WHERE id = 'existing'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(notebook, "Existing notebook");
        let applied = pool
            .acquire()
            .await
            .unwrap()
            .list_applied_migrations()
            .await
            .unwrap();
        assert_eq!(applied.len(), MIGRATOR.iter().count());
        assert_eq!(applied[0].checksum, alternate.checksum);
    }

    #[tokio::test]
    async fn rejects_checksums_from_changed_sql() {
        let pool = init_memory_pool().await.unwrap();
        let first = MIGRATOR.iter().next().unwrap();
        let changed = first
            .sql
            .replace("CREATE TABLE notebooks", "CREATE TABLE notes");
        let checksum = Sha384::digest(changed.as_bytes()).to_vec();
        sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = ?")
            .bind(checksum)
            .bind(first.version)
            .execute(&pool)
            .await
            .unwrap();
        assert!(matches!(
            run_migrations(&pool).await,
            Err(MigrateError::VersionMismatch(version)) if version == first.version
        ));
    }
}
