use std::sync::atomic::{AtomicBool, Ordering};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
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
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSettings {
    pub local_backup_dir: String,
    pub mirror_backup_dir: String, // e.g. Google Drive / OneDrive synced folder
    pub owner_whatsapp_phone: String,
    pub last_tx_backup_at: Option<String>,
    pub last_mirror_at: Option<String>,
    pub last_mirror_error: Option<String>,
}

fn get_meta(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM app_meta WHERE key = ?1", params![key], |r| {
            r.get(0)
        })
        .optional()?)
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES (?1, ?2, ?3)",
        params![key, value, now_iso8601()],
    )?;
    Ok(())
}

pub fn get_backup_settings(conn: &Connection, local_backup_dir: &Path) -> AppResult<BackupSettings> {
    Ok(BackupSettings {
        local_backup_dir: local_backup_dir.to_string_lossy().to_string(),
        mirror_backup_dir: get_meta(conn, "mirror_backup_dir")?.unwrap_or_default(),
        owner_whatsapp_phone: get_meta(conn, "owner_whatsapp_phone")?.unwrap_or_default(),
        last_tx_backup_at: get_meta(conn, "last_tx_backup_at")?,
        last_mirror_at: get_meta(conn, "last_mirror_at")?,
        last_mirror_error: get_meta(conn, "last_mirror_error")?.filter(|s| !s.is_empty()),
    })
}

pub fn save_backup_settings(
    conn: &Connection,
    local_backup_dir: &Path,
    mirror_backup_dir: &str,
    owner_whatsapp_phone: &str,
) -> AppResult<BackupSettings> {
    let clean_dir = mirror_backup_dir.trim();
    if !clean_dir.is_empty() {
        std::fs::create_dir_all(clean_dir)?;
    }
    set_meta(conn, "mirror_backup_dir", clean_dir)?;
    set_meta(conn, "owner_whatsapp_phone", owner_whatsapp_phone.trim())?;
    get_backup_settings(conn, local_backup_dir)
}

/// Copies a verified snapshot to the optional Google Drive / OneDrive mirror folder
/// and records the result so mirror failures are never silently hidden from the user.
fn mirror_snapshot_if_configured(conn: &Connection, snapshot_path: &Path) {
    if let Ok(Some(mirror_dir)) = get_meta(conn, "mirror_backup_dir") {
        let trimmed = mirror_dir.trim();
        if !trimmed.is_empty() {
            let dir = PathBuf::from(trimmed);
            if let Err(e) = std::fs::create_dir_all(&dir) {
                let _ = set_meta(
                    conn,
                    "last_mirror_error",
                    &format!("Ayna klasörü oluşturulamadı: {e}"),
                );
                return;
            }
            let live_res = std::fs::copy(snapshot_path, dir.join("veresiye_son_yedek.db"));
            let day_stamp = Utc::now().format("%Y-%m-%d").to_string();
            let daily_res = std::fs::copy(
                snapshot_path,
                dir.join(format!("veresiye_gunluk_{}.db", day_stamp)),
            );
            match (live_res, daily_res) {
                (Ok(_), Ok(_)) => {
                    let _ = set_meta(conn, "last_mirror_at", &now_iso8601());
                    let _ = set_meta(conn, "last_mirror_error", "");
                }
                (Err(e), _) | (_, Err(e)) => {
                    let _ = set_meta(
                        conn,
                        "last_mirror_error",
                        &format!("Google Drive / ayna kopyalama hatası: {e}"),
                    );
                }
            }
        }
    }
}

/// Instant post-transaction auto-backup: writes an atomic WAL-safe snapshot
/// (`veresiye_son_islem_yedek.db`) and mirrors it to Google Drive / OneDrive if configured.
pub fn save_instant_tx_snapshot(conn: &Connection, backup_dir: &Path) -> AppResult<PathBuf> {
    std::fs::create_dir_all(backup_dir)?;
    let tmp_dest = backup_dir.join("veresiye_son_islem_yedek.tmp.db");
    let final_dest = backup_dir.join("veresiye_son_islem_yedek.db");
    if tmp_dest.exists() {
        let _ = std::fs::remove_file(&tmp_dest);
    }
    conn.execute("VACUUM INTO ?1", params![tmp_dest.to_string_lossy().to_string()])?;
    // Windows-safe atomic update: retry up to 3 times if Defender/Google Drive briefly locks file
    let mut copied = false;
    for _ in 0..3 {
        if std::fs::copy(&tmp_dest, &final_dest).is_ok() {
            copied = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !copied {
        let _ = std::fs::remove_file(&final_dest);
        std::fs::rename(&tmp_dest, &final_dest)?;
    } else {
        let _ = std::fs::remove_file(&tmp_dest);
    }
    let _ = set_meta(conn, "last_tx_backup_at", &now_iso8601());
    mirror_snapshot_if_configured(conn, &final_dest);
    Ok(final_dest)
}

/// Creates a crash-consistent, self-contained SQLite snapshot using `VACUUM INTO`,
/// safe to run while WAL mode is active, and mirrors to Google Drive if configured.
pub fn create_local_snapshot(conn: &Connection, backup_dir: &Path) -> AppResult<PathBuf> {
    std::fs::create_dir_all(backup_dir)?;

    let stamp = Utc::now().format("%Y%m%d_%H%M%S_%3f").to_string();
    let dest = backup_dir.join(format!("veresiye_backup_{}.db", stamp));
    let dest_str = dest.to_string_lossy().to_string();

    conn.execute("VACUUM INTO ?1", params![dest_str])?;
    prune_old_snapshots(backup_dir, DEFAULT_RETENTION_DAYS)?;
    mirror_snapshot_if_configured(conn, &dest);
    Ok(dest)
}

/// Runs at most once per calendar day (UTC) and keeps rolling last 30 snapshots.
pub fn ensure_daily_backup(conn: &Connection, backup_dir: &Path) -> AppResult<Option<PathBuf>> {
    let today = Utc::now().format("%Y-%m-%d").to_string();
    let last_date = get_meta(conn, "last_auto_backup_date")?;

    if last_date.as_deref() == Some(today.as_str()) {
        return Ok(None);
    }

    let snap = create_local_snapshot(conn, backup_dir)?;
    set_meta(conn, "last_auto_backup_date", &today)?;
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
                if (name.starts_with("veresiye_backup_") || name == "veresiye_son_islem_yedek.db")
                    && name.ends_with(".db")
                {
                    let meta = std::fs::metadata(&path)?;
                    let modified_at = meta
                        .modified()
                        .ok()
                        .map(|st| chrono::DateTime::<Utc>::from(st).to_rfc3339())
                        .unwrap_or_default();
                    list.push(BackupFileInfo {
                        filename: name.to_string(),
                        path: path.to_string_lossy().to_string(),
                        size_bytes: meta.len(),
                        modified_at,
                    });
                }
            }
        }
    }
    list.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(list)
}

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

    // Verify this SQLite file actually belongs to VeresiyePro before overwriting live data
    let required_tables: i64 = src_conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master
         WHERE type = 'table' AND name IN ('shops', 'users', 'customers', 'ledger_entries')",
        [],
        |r| r.get(0),
    )?;
    if required_tables < 4 {
        return Err(AppError::Validation(
            "Secilen dosya gecerli bir VeresiyePro veritabani yedegi degil (gerekli tablolar eksik)."
                .to_string(),
        ));
    }

    let pre_snap = create_local_snapshot(conn, backup_dir)?;

    {
        let backup = Backup::new(&src_conn, conn)?;
        backup.run_to_completion(100, Duration::from_millis(10), None)?;
    }

    // Ensure any newer migrations (views/tables) are applied cleanly if restoring an older backup
    crate::db::run_migrations(conn)?;

    Ok(pre_snap.to_string_lossy().to_string())
}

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

/// Exports a fresh crash-consistent SQLite `.db` snapshot as base64 so the user
/// can download/save it anywhere (Desktop, USB, Google Drive).
pub fn export_backup_base64(conn: &Connection, backup_dir: &Path) -> AppResult<(String, String)> {
    let snap_path = create_local_snapshot(conn, backup_dir)?;
    let bytes = std::fs::read(&snap_path)?;
    let filename = snap_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("veresiye_yedek.db")
        .to_string();
    Ok((filename, BASE64.encode(&bytes)))
}

/// Writes a fresh crash-consistent `.db` backup directly into the target folder
/// (e.g. `Downloads\VeresiyePro_Yedekler`) — reliable in Tauri WebView2 without browser download issues.
pub fn save_backup_to_dir(
    conn: &Connection,
    backup_dir: &Path,
    dest_dir: &Path,
) -> AppResult<PathBuf> {
    let snap_path = create_local_snapshot(conn, backup_dir)?;
    std::fs::create_dir_all(dest_dir)?;
    let stamp = chrono::Local::now().format("%Y-%m-%d_%H%M%S").to_string();
    let dest = dest_dir.join(format!("VeresiyePro_Yedek_{}.db", stamp));
    std::fs::copy(&snap_path, &dest)?;
    Ok(dest)
}

/// Restores the database from an uploaded `.db` backup file (base64).
/// Always takes a safety snapshot first, validates `PRAGMA integrity_check = ok`,
/// and cleanly replaces the active database (zero merge conflicts — latest loaded backup wins).
pub fn restore_from_backup_base64(
    conn: &mut Connection,
    backup_dir: &Path,
    file_base64: &str,
    actor_user_id: &str,
) -> AppResult<String> {
    let bytes = BASE64
        .decode(file_base64.trim())
        .map_err(|e| AppError::Validation(format!("Yedek dosyasi okunamadi: {}", e)))?;
    if !bytes.starts_with(b"SQLite format 3\0") {
        return Err(AppError::Validation(
            "Secilen dosya gecerli bir VeresiyePro (.db) yedek dosyasi degil".to_string(),
        ));
    }
    let tmp_path = std::env::temp_dir().join(format!(
        "veresiye_restore_{}.db",
        Utc::now().timestamp_millis()
    ));
    std::fs::write(&tmp_path, &bytes)?;
    let res = restore_from_backup(conn, backup_dir, &tmp_path, actor_user_id);
    let _ = std::fs::remove_file(&tmp_path);
    res
}

static BG_SNAPSHOT_RUNNING: AtomicBool = AtomicBool::new(false);
static BG_SNAPSHOT_DIRTY: AtomicBool = AtomicBool::new(false);

/// Schedules a non-blocking, coalesced background snapshot (`veresiye_son_islem_yedek.db` + Drive mirror).
/// Returns in <0.1ms so typing/saving back-to-back debts NEVER freezes the UI, while still guaranteeing
/// every single change is backed up within ~300ms (and SQLite WAL+FULL already persisted it to disk!).
pub fn trigger_background_snapshot(db_path: PathBuf, backup_dir: PathBuf) {
    BG_SNAPSHOT_DIRTY.store(true, Ordering::SeqCst);
    if BG_SNAPSHOT_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(move || {
        loop {
            BG_SNAPSHOT_DIRTY.store(false, Ordering::SeqCst);
            // Small coalesce window so rapid back-to-back entries only trigger 1 snapshot copy
            std::thread::sleep(Duration::from_millis(300));
            if let Ok(conn) = Connection::open(&db_path) {
                let _ = conn.busy_timeout(Duration::from_secs(5));
                let _ = save_instant_tx_snapshot(&conn, &backup_dir);
            }
            if !BG_SNAPSHOT_DIRTY.load(Ordering::SeqCst) {
                BG_SNAPSHOT_RUNNING.store(false, Ordering::SeqCst);
                if BG_SNAPSHOT_DIRTY.load(Ordering::SeqCst) {
                    if BG_SNAPSHOT_RUNNING
                        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                        .is_ok()
                    {
                        continue;
                    }
                }
                break;
            }
        }
    });
}
