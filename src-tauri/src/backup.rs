use chrono::Utc;
use rusqlite::{backup::Backup, params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::db::now_iso8601;
use crate::error::{AppError, AppResult};
use crate::models::UserRole;

const DEFAULT_RETENTION_DAYS: usize = 30;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupFileInfo {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
}

/// Creates a crash-consistent, self-contained SQLite snapshot using `VACUUM INTO`,
/// safe to run while WAL mode is active.
pub fn create_local_snapshot(conn: &Connection, backup_dir: &Path) -> AppResult<PathBuf> {
    std::fs::create_dir_all(backup_dir)?;

    let stamp = Utc::now().format("%Y%m%d_%H%M%S_%3f").to_string();
    let dest = backup_dir.join(format!("veresiye_backup_{}.db", stamp));
    let dest_str = dest.to_string_lossy().to_string();

    conn.execute("VACUUM INTO ?1", params![dest_str])?;
    prune_old_snapshots(backup_dir, DEFAULT_RETENTION_DAYS)?;
    Ok(dest)
}

/// Runs at most once per calendar day (UTC) and keeps rolling last 30 snapshots.
pub fn ensure_daily_backup(conn: &Connection, backup_dir: &Path) -> AppResult<Option<PathBuf>> {
    let today = Utc::now().format("%Y-%m-%d").to_string();
    let last_date: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'last_auto_backup_date'",
            [],
            |r| r.get(0),
        )
        .optional()?;

    if last_date.as_deref() == Some(today.as_str()) {
        return Ok(None);
    }

    let snap = create_local_snapshot(conn, backup_dir)?;
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('last_auto_backup_date', ?1, ?2)",
        params![today, now_iso8601()],
    )?;
    Ok(Some(snap))
}

pub fn list_local_backups(backup_dir: &Path) -> AppResult<Vec<BackupFileInfo>> {
    if !backup_dir.exists() {
        return Ok(Vec::new());
    }

    let mut list = Vec::new();
    for entry in std::fs::read_dir(backup_dir)? {
        let path = entry?.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("veresiye_backup_") && name.ends_with(".db") {
                    let meta = std::fs::metadata(&path)?;
                    list.push(BackupFileInfo {
                        filename: name.to_string(),
                        path: path.to_string_lossy().to_string(),
                        size_bytes: meta.len(),
                    });
                }
            }
        }
    }
    list.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(list)
}

/// Admin-only safe restore:
/// 1) Verifies integrity of backup file (`PRAGMA integrity_check == ok`)
/// 2) Takes a pre-restore safety snapshot of the current DB
/// 3) Restores online via SQLite Backup API so active WAL handles stay consistent.
pub fn restore_from_backup(
    conn: &mut Connection,
    backup_dir: &Path,
    source_backup_path: &Path,
    actor_user_id: &str,
) -> AppResult<String> {
    let role_str: Option<String> = conn
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![actor_user_id],
            |r| r.get(0),
        )
        .optional()?;
    if !matches!(
        role_str.as_deref().and_then(UserRole::from_str),
        Some(UserRole::Admin)
    ) {
        return Err(AppError::Forbidden(
            "Yedekten geri yukleme yalnizca Isletme Sahibi (Admin) yetkisi gerektirir".to_string(),
        ));
    }

    if !source_backup_path.exists() {
        return Err(AppError::NotFound("Yedek dosyasi bulunamadi".to_string()));
    }

    let src_conn = Connection::open(source_backup_path)?;
    let integrity: String = src_conn.query_row("PRAGMA integrity_check;", [], |r| r.get(0))?;
    if integrity.to_lowercase() != "ok" {
        return Err(AppError::Validation(format!(
            "Yedek dosyasi bozuk: {}",
            integrity
        )));
    }

    // Take safety snapshot before overwriting
    let pre_snap = create_local_snapshot(conn, backup_dir)?;

    {
        let backup = Backup::new(&src_conn, conn)?;
        backup.run_to_completion(100, Duration::from_millis(10), None)?;
    }

    Ok(pre_snap.to_string_lossy().to_string())
}

/// Keeps the most recent `max_files` snapshots and removes older `.db` backups.
pub fn prune_old_snapshots(backup_dir: &Path, max_files: usize) -> AppResult<usize> {
    if !backup_dir.exists() {
        return Ok(0);
    }

    let mut backups: Vec<PathBuf> = std::fs::read_dir(backup_dir)?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with("veresiye_backup_") && n.ends_with(".db"))
                    .unwrap_or(false)
        })
        .collect();

    backups.sort();

    let mut removed = 0usize;
    if backups.len() > max_files {
        let to_remove = backups.len() - max_files;
        for old_path in backups.into_iter().take(to_remove) {
            std::fs::remove_file(old_path)?;
            removed += 1;
        }
    }

    Ok(removed)
}
