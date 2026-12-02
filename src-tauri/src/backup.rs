use chrono::{NaiveDateTime, Utc};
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
    prune_tiered(backup_dir)?;
    // Remember when the last snapshot was taken (shown in the UI, drives the periodic scheduler).
    let _ = conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('last_backup_at', ?1, ?2)",
        params![now_iso8601(), now_iso8601()],
    );
    Ok(dest)
}

/// Snapshot + second copy in a user-visible folder (e.g. Documents). A failing mirror never
/// fails the primary backup.
pub fn backup_now(
    conn: &Connection,
    backup_dir: &Path,
    mirror_dir: Option<&Path>,
) -> AppResult<PathBuf> {
    let snap = create_local_snapshot(conn, backup_dir)?;
    if let Some(mirror) = mirror_dir {
        let _ = mirror_snapshot(&snap, mirror);
    }
    // Kullanıcının seçtiği ek klasör (ör. Google Drive masaüstü klasörü).
    if let Some(extra) = extra_backup_dir(conn) {
        let _ = mirror_snapshot(&snap, &extra);
    }
    Ok(snap)
}

/// "Yedekle / Yükle" ekranındaki "Güncel yedeği indir (.db)": tutarlı bir anlık kopya alır ve
/// dosya adı + base64 içerik döner; arayüz bunu kullanıcının seçtiği yere indirir.
pub fn export_backup_base64(
    conn: &Connection,
    backup_dir: &Path,
    mirror_dir: Option<&Path>,
) -> AppResult<(String, String)> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let snap = backup_now(conn, backup_dir, mirror_dir)?;
    let bytes = std::fs::read(&snap)?;
    let name = snap
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("veresiye_yedek.db")
        .to_string();
    Ok((name, STANDARD.encode(bytes)))
}

/// Her işlemden sonra güncellenen tek dosyalık "son işlem" yedeği.
pub const LAST_OP_BACKUP_NAME: &str = "veresiye_son_islem_yedek.db";

/// Her kayıt (borç, tahsilat, yeni cari, iptal, aktarım) sonrası çağrılır: veritabanının tutarlı
/// bir kopyasını `veresiye_son_islem_yedek.db` olarak yazar (tmp + rename; yarım dosya kalmaz) ve
/// Belgeler / ek klasör (ör. Google Drive masaüstü) kopyalarını arka planda günceller.
/// Hata hiçbir zaman asıl işlemi bozmaz; çağıran sonucu yok sayar.
pub fn write_last_op_backup(
    conn: &Connection,
    backup_dir: &Path,
    mirror_dir: Option<&Path>,
    extra_dir: Option<&Path>,
) -> AppResult<PathBuf> {
    std::fs::create_dir_all(backup_dir)?;
    let tmp = backup_dir.join("veresiye_son_islem_yedek.tmp");
    let _ = std::fs::remove_file(&tmp);
    conn.execute("VACUUM INTO ?1", params![tmp.to_string_lossy().to_string()])?;
    let dest = backup_dir.join(LAST_OP_BACKUP_NAME);
    std::fs::rename(&tmp, &dest)?;

    let targets: Vec<PathBuf> = mirror_dir
        .into_iter()
        .chain(extra_dir)
        .map(|p| p.to_path_buf())
        .collect();
    if !targets.is_empty() {
        let src = dest.clone();
        // Ağ/Drive klasörleri yavaş olabilir: arayüzü bekletmemek için ayrı iş parçacığı.
        std::thread::spawn(move || {
            for dir in targets {
                if std::fs::create_dir_all(&dir).is_err() {
                    continue;
                }
                let tmp = dir.join("veresiye_son_islem_yedek.tmp");
                if std::fs::copy(&src, &tmp).is_ok() {
                    let _ = std::fs::rename(&tmp, dir.join(LAST_OP_BACKUP_NAME));
                }
            }
        });
    }
    Ok(dest)
}

pub fn extra_backup_dir(conn: &Connection) -> Option<PathBuf> {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'extra_backup_dir'",
        [],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .map(|v| v.trim().to_string())
    .filter(|v| !v.is_empty())
    .map(PathBuf::from)
}

pub fn set_extra_backup_dir(conn: &Connection, dir: &str) -> AppResult<()> {
    let dir = dir.trim();
    if !dir.is_empty() {
        std::fs::create_dir_all(dir)?;
        // yazılabilirlik testi
        let probe = Path::new(dir).join(".veresiye_probe");
        std::fs::write(&probe, b"ok")?;
        let _ = std::fs::remove_file(&probe);
    }
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('extra_backup_dir', ?1, ?2)",
        params![dir, now_iso8601()],
    )?;
    Ok(())
}

fn mirror_snapshot(src: &Path, mirror_dir: &Path) -> AppResult<()> {
    std::fs::create_dir_all(mirror_dir)?;
    if let Some(name) = src.file_name() {
        std::fs::copy(src, mirror_dir.join(name))?;
    }
    prune_tiered(mirror_dir)?;
    Ok(())
}

/// Takes a backup when the last one is older than `min_interval_secs` (or none exists).
/// Called at startup and from the background scheduler.
pub fn ensure_periodic_backup(
    conn: &Connection,
    backup_dir: &Path,
    mirror_dir: Option<&Path>,
    min_interval_secs: i64,
) -> AppResult<Option<PathBuf>> {
    let last: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'last_backup_at'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(ts) = last {
        if let Ok(prev) = chrono::DateTime::parse_from_rfc3339(&ts) {
            let age = Utc::now().signed_duration_since(prev.with_timezone(&Utc));
            if age.num_seconds() < min_interval_secs {
                return Ok(None);
            }
        }
    }
    Ok(Some(backup_now(conn, backup_dir, mirror_dir)?))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupStatus {
    pub last_backup_at: Option<String>,
    pub backup_dir: String,
    pub mirror_dir: Option<String>,
    pub backup_count: usize,
}

pub fn backup_status(
    conn: &Connection,
    backup_dir: &Path,
    mirror_dir: Option<&Path>,
) -> AppResult<BackupStatus> {
    let last_backup_at: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'last_backup_at'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(BackupStatus {
        last_backup_at,
        backup_dir: backup_dir.to_string_lossy().to_string(),
        mirror_dir: mirror_dir.map(|p| p.to_string_lossy().to_string()),
        backup_count: list_local_backups(backup_dir)?.len(),
    })
}

fn backup_stamp(name: &str) -> Option<NaiveDateTime> {
    let rest = name.strip_prefix("veresiye_backup_")?;
    if rest.len() < 15 {
        return None;
    }
    NaiveDateTime::parse_from_str(&rest[..15], "%Y%m%d_%H%M%S").ok()
}

/// Retention: keep every snapshot from the last 24 hours (max 96), plus the newest snapshot of
/// each earlier day for the last `DEFAULT_RETENTION_DAYS` days. Everything else is removed.
pub fn prune_tiered(backup_dir: &Path) -> AppResult<usize> {
    if !backup_dir.exists() {
        return Ok(0);
    }
    let now = Utc::now().naive_utc();
    let mut files: Vec<(PathBuf, NaiveDateTime)> = Vec::new();
    for entry in std::fs::read_dir(backup_dir)? {
        let path = entry?.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.ends_with(".db") {
            continue;
        }
        if let Some(stamp) = backup_stamp(name) {
            files.push((path.clone(), stamp));
        }
    }
    // newest first
    files.sort_by(|a, b| b.1.cmp(&a.1));

    let mut removed = 0usize;
    let mut recent_kept = 0usize;
    let mut seen_days: Vec<chrono::NaiveDate> = Vec::new();
    for (path, stamp) in files {
        let age_hours = now.signed_duration_since(stamp).num_hours();
        let keep = if age_hours < 24 && recent_kept < 96 {
            recent_kept += 1;
            true
        } else {
            let day = stamp.date();
            if age_hours < 24 * DEFAULT_RETENTION_DAYS as i64
                && !seen_days.contains(&day)
                && seen_days.len() < DEFAULT_RETENTION_DAYS
            {
                seen_days.push(day);
                true
            } else {
                false
            }
        };
        if !keep {
            std::fs::remove_file(path)?;
            removed += 1;
        }
    }
    Ok(removed)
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


#[cfg(test)]
mod tiered_tests {
    use super::*;
    use chrono::Duration as ChronoDuration;

    fn touch(dir: &Path, when: NaiveDateTime, ms: u32) -> PathBuf {
        let name = format!("veresiye_backup_{}_{:03}.db", when.format("%Y%m%d_%H%M%S"), ms);
        let p = dir.join(name);
        std::fs::write(&p, b"x").unwrap();
        p
    }

    #[test]
    fn keeps_recent_and_one_per_older_day() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let now = Utc::now().naive_utc();

        let recent_a = touch(d, now - ChronoDuration::hours(1), 1);
        let recent_b = touch(d, now - ChronoDuration::hours(5), 2);
        let two_days_new = touch(d, now - ChronoDuration::hours(50), 3);
        let two_days_old = touch(d, now - ChronoDuration::hours(50) - ChronoDuration::minutes(1), 4);
        let ancient = touch(d, now - ChronoDuration::days(45), 5);

        prune_tiered(d).unwrap();

        assert!(recent_a.exists());
        assert!(recent_b.exists());
        assert!(two_days_new.exists());
        assert!(!two_days_old.exists());
        assert!(!ancient.exists());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSummary {
    pub customer_count: i64,
    pub debtor_count: i64,
    pub total_receivable_kurus: i64,
    pub entry_count: i64,
    pub last_entry_at: Option<String>,
}

/// Yedek dosyasının özetini (müşteri sayısı, toplam alacak, son kayıt) salt okunur açarak çıkarır.
pub fn summarize_backup(path: &Path) -> AppResult<BackupSummary> {
    if !path.exists() {
        return Err(AppError::NotFound("Yedek dosyasi bulunamadi".to_string()));
    }
    let conn = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let (customer_count, debtor_count, total): (i64, i64, i64) = conn.query_row(
        "SELECT COUNT(*),
                COALESCE(SUM(CASE WHEN balance_kurus > 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN balance_kurus > 0 THEN balance_kurus ELSE 0 END), 0)
         FROM v_customer_balances",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let (entry_count, last_entry_at): (i64, Option<String>) = conn.query_row(
        "SELECT COUNT(*), MAX(created_at) FROM ledger_entries",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(BackupSummary {
        customer_count,
        debtor_count,
        total_receivable_kurus: total,
        entry_count,
        last_entry_at,
    })
}
