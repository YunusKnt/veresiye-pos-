use chrono::Utc;
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

use crate::auth::{generate_salt_hex, hash_secret_pbkdf2};
use crate::error::{AppError, AppResult};
use crate::models::DbHealthStatus;

const MIGRATION_001_SQL: &str = include_str!("../migrations/001_initial_schema.sql");
const MIGRATION_002_SQL: &str = include_str!("../migrations/002_auth_and_sync.sql");
const MIGRATION_003_SQL: &str = include_str!("../migrations/003_accuracy_and_archives.sql");
const MIGRATION_004_SQL: &str = include_str!("../migrations/004_safe_last_tx_dates.sql");

pub struct AppState {
    pub conn: Mutex<Connection>,
    pub db_path: PathBuf,
    pub backup_dir: PathBuf,
    pub device_id: String,
}

pub fn new_uuid_v7() -> String {
    Uuid::now_v7().to_string()
}

pub fn now_iso8601() -> String {
    Utc::now().to_rfc3339()
}

pub fn open_crash_safe_db(db_path: &Path) -> AppResult<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let conn = Connection::open(db_path)?;

    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        PRAGMA temp_store = MEMORY;
        ",
    )?;

    verify_crash_safety_pragmas(&conn)?;
    run_migrations(&conn)?;
    Ok(conn)
}

pub fn verify_crash_safety_pragmas(conn: &Connection) -> AppResult<DbHealthStatus> {
    let journal_mode: String =
        conn.query_row("PRAGMA journal_mode;", [], |row| row.get(0))?;
    let synchronous_level: i64 =
        conn.query_row("PRAGMA synchronous;", [], |row| row.get(0))?;
    let foreign_keys: i64 =
        conn.query_row("PRAGMA foreign_keys;", [], |row| row.get(0))?;

    if journal_mode.to_lowercase() != "wal" {
        return Err(AppError::CrashSafety(format!(
            "journal_mode WAL olmali, mevcut: {}",
            journal_mode
        )));
    }
    if synchronous_level != 2 {
        return Err(AppError::CrashSafety(format!(
            "synchronous FULL (2) olmali, mevcut: {}",
            synchronous_level
        )));
    }
    if foreign_keys != 1 {
        return Err(AppError::CrashSafety(
            "foreign_keys aktif (1) olmali".to_string(),
        ));
    }

    let pending_outbox_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM outbox_events WHERE sync_status = 'pending'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    let recoverable_draft_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM draft_recovery", [], |row| row.get(0))
        .unwrap_or(0);

    Ok(DbHealthStatus {
        journal_mode,
        synchronous_level,
        foreign_keys_enabled: foreign_keys == 1,
        pending_outbox_count,
        recoverable_draft_count,
    })
}

pub fn run_migrations(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );",
    )?;

    let v1: i64 = conn.query_row(
        "SELECT COUNT(*) FROM schema_migrations WHERE version = 1",
        [],
        |row| row.get(0),
    )?;
    if v1 == 0 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(MIGRATION_001_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, '001_initial_schema', ?1)",
            params![now_iso8601()],
        )?;
        tx.commit()?;
    }

    let v2: i64 = conn.query_row(
        "SELECT COUNT(*) FROM schema_migrations WHERE version = 2",
        [],
        |row| row.get(0),
    )?;
    if v2 == 0 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(MIGRATION_002_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (2, '002_auth_and_sync', ?1)",
            params![now_iso8601()],
        )?;
        tx.commit()?;
    }

    let v3: i64 = conn.query_row(
        "SELECT COUNT(*) FROM schema_migrations WHERE version = 3",
        [],
        |row| row.get(0),
    )?;
    if v3 == 0 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(MIGRATION_003_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (3, '003_accuracy_and_archives', ?1)",
            params![now_iso8601()],
        )?;
        tx.commit()?;
    }

    let v4: i64 = conn.query_row(
        "SELECT COUNT(*) FROM schema_migrations WHERE version = 4",
        [],
        |row| row.get(0),
    )?;
    if v4 == 0 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(MIGRATION_004_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (4, '004_safe_last_tx_dates', ?1)",
            params![now_iso8601()],
        )?;
        tx.commit()?;
    }

    Ok(())
}

/// Ensures a default local shop, admin user (default password 'admin123', PIN '1234'),
/// sync_state row, and stable device_id exist on first run.
pub fn bootstrap_local_shop(
    conn: &mut Connection,
    shop_name: &str,
    admin_name: &str,
    admin_contact: &str,
) -> AppResult<(String, String, String)> {
    let tx = conn.transaction()?;

    let existing_shop: Option<String> = tx
        .query_row("SELECT id FROM shops LIMIT 1", [], |row| row.get(0))
        .ok();

    let shop_id = match existing_shop {
        Some(id) => id,
        None => {
            let id = new_uuid_v7();
            let now = now_iso8601();
            tx.execute(
                "INSERT INTO shops (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
                params![id, shop_name, now, now],
            )?;
            tx.execute(
                "INSERT INTO sync_state (shop_id, supabase_url, supabase_anon_key, last_pulled_cursor, status, updated_at)
                 VALUES (?1, '', '', '1970-01-01T00:00:00Z', 'offline', ?2)",
                params![id, now],
            )?;
            id
        }
    };

    let existing_admin: Option<String> = tx
        .query_row(
            "SELECT id FROM users WHERE shop_id = ?1 AND role = 'admin' LIMIT 1",
            params![shop_id],
            |row| row.get(0),
        )
        .ok();

    let admin_id = match existing_admin {
        Some(id) => id,
        None => {
            let id = new_uuid_v7();
            let now = now_iso8601();
            let pw_salt = generate_salt_hex();
            let pw_hash = hash_secret_pbkdf2("admin123", &pw_salt);
            let pin_salt = generate_salt_hex();
            let pin_hash = hash_secret_pbkdf2("1234", &pin_salt);
            tx.execute(
                "INSERT INTO users (id, shop_id, full_name, email_or_phone, role, password_hash, password_salt, pin_hash, pin_salt, is_active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'admin', ?5, ?6, ?7, ?8, 1, ?9, ?10)",
                params![id, shop_id, admin_name, admin_contact, pw_hash, pw_salt, pin_hash, pin_salt, now, now],
            )?;
            id
        }
    };

    let existing_device: Option<String> = tx
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'device_id'",
            [],
            |row| row.get(0),
        )
        .ok();

    let device_id = match existing_device {
        Some(id) => id,
        None => {
            let id = new_uuid_v7();
            tx.execute(
                "INSERT INTO app_meta (key, value, updated_at) VALUES ('device_id', ?1, ?2)",
                params![id, now_iso8601()],
            )?;
            id
        }
    };

    tx.commit()?;
    Ok((shop_id, admin_id, device_id))
}
