use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tauri::State;

use crate::auth::{
    self, AuthSessionView, CreateCashierInput, LoginPasswordInput, UnlockPinInput,
};
use crate::backup::{self, BackupFileInfo, BackupSettings};
use crate::db::{verify_crash_safety_pragmas, AppState};
use crate::drafts;
use crate::error::{AppError, AppResult};
use crate::exa_import::{self, ExaImportResult, ExaPreviewResult, ImportExaInput};
use crate::ledger;
use crate::migration::{
    self, CommitImportInput, CommitImportResult, ImportBatchRecord, RollbackImportResult,
};
use crate::models::{
    CreateCustomerInput, CustomerBalance, DashboardSummary, DbHealthStatus, DraftRecord,
    EditLedgerEntryInput, LedgerEntryRecord, RecordCollectionInput, RecordDebtInput,
    RecordOpeningBalanceInput, SessionContext, ShopSettings, UpdateCustomerInput,
    UpdateShopSettingsInput, UpsertDraftInput, UserSummary, VoidEntryInput,
    WriteOffSmallChangeInput,
};
use crate::receipt::{self, PrinterInfo, ReceiptLine};
use crate::reports::{self, PeriodReport, ReportArchiveItem};
use crate::sync::{self, SyncConfigInput, SyncRunResult, SyncStatusInfo};

#[tauri::command]
pub fn get_db_health(state: State<'_, AppState>) -> AppResult<DbHealthStatus> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    verify_crash_safety_pragmas(&conn)
}

#[tauri::command]
pub fn get_session_context(state: State<'_, AppState>) -> AppResult<SessionContext> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    ledger::get_session_context(&conn, &state.device_id)
}

// ---- Auth Commands ----
#[tauri::command]
pub fn restore_cached_session(
    state: State<'_, AppState>,
    mobile_state: State<'_, crate::mobile::MobileState>,
) -> AppResult<Option<AuthSessionView>> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = auth::restore_cached_session(&conn)?;
    mobile_state
        .desktop_unlocked
        .store(res.is_some(), Ordering::Relaxed);
    Ok(res)
}

#[tauri::command]
pub fn login_with_password(
    state: State<'_, AppState>,
    mobile_state: State<'_, crate::mobile::MobileState>,
    input: LoginPasswordInput,
) -> AppResult<AuthSessionView> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = auth::login_with_password(&mut conn, input)?;
    mobile_state.desktop_unlocked.store(true, Ordering::Relaxed);
    Ok(res)
}

#[tauri::command]
pub fn is_default_pin(state: State<'_, AppState>, user_id: String) -> AppResult<bool> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::is_default_pin(&conn, &user_id)
}

#[tauri::command]
pub fn change_pin(
    state: State<'_, AppState>,
    user_id: String,
    current_pin: String,
    new_pin: String,
) -> AppResult<()> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::change_pin(&mut conn, &user_id, &current_pin, &new_pin)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(())
}

#[tauri::command]
pub fn any_default_password(state: State<'_, AppState>) -> AppResult<bool> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::any_default_password(&conn)
}

#[tauri::command]
pub fn change_password(
    state: State<'_, AppState>,
    user_id: String,
    current_password: String,
    new_password: String,
) -> AppResult<()> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::change_password(&mut conn, &user_id, &current_password, &new_password)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(())
}

#[tauri::command]
pub fn unlock_with_pin(
    state: State<'_, AppState>,
    mobile_state: State<'_, crate::mobile::MobileState>,
    input: UnlockPinInput,
) -> AppResult<AuthSessionView> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = auth::unlock_with_pin(&mut conn, input)?;
    mobile_state.desktop_unlocked.store(true, Ordering::Relaxed);
    Ok(res)
}

#[tauri::command]
pub fn logout(
    state: State<'_, AppState>,
    mobile_state: State<'_, crate::mobile::MobileState>,
) -> AppResult<()> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    mobile_state.desktop_unlocked.store(false, Ordering::Relaxed);
    auth::logout(&mut conn)
}

#[tauri::command]
pub fn set_desktop_lock_state(
    mobile_state: State<'_, crate::mobile::MobileState>,
    unlocked: bool,
) -> AppResult<()> {
    mobile_state
        .desktop_unlocked
        .store(unlocked, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn create_cashier_user(
    state: State<'_, AppState>,
    input: CreateCashierInput,
) -> AppResult<UserSummary> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::create_cashier_user(&mut conn, input)
}

// ---- Cloud Sync Commands ----
#[tauri::command]
pub fn configure_cloud_sync(
    state: State<'_, AppState>,
    input: SyncConfigInput,
) -> AppResult<SyncStatusInfo> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    sync::configure_cloud_sync(&mut conn, input)
}

#[tauri::command]
pub fn get_sync_status(state: State<'_, AppState>, shop_id: String) -> AppResult<SyncStatusInfo> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    sync::get_sync_status(&conn, &shop_id)
}

#[tauri::command]
pub async fn sync_now(state: State<'_, AppState>, shop_id: String) -> AppResult<SyncRunResult> {
    sync::run_sync_cycle(&state.conn, &shop_id).await
}

// ---- Migration & Reporting Commands ----
#[tauri::command]
pub fn commit_import_batch(
    state: State<'_, AppState>,
    input: CommitImportInput,
) -> AppResult<CommitImportResult> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = migration::commit_import_batch(&mut conn, input)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}


#[tauri::command]
pub fn preview_exa_backup(filename: String, file_base64: String) -> AppResult<ExaPreviewResult> {
    exa_import::preview_exa_backup(&filename, &file_base64)
}

#[tauri::command]
pub fn import_exa_backup(
    state: State<'_, AppState>,
    input: ImportExaInput,
) -> AppResult<ExaImportResult> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = exa_import::import_exa_backup(&mut conn, input)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}

#[tauri::command]
pub fn rollback_import_batch(
    state: State<'_, AppState>,
    shop_id: String,
    batch_id: String,
    actor_user_id: String,
    device_id: String,
) -> AppResult<RollbackImportResult> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res =
        migration::rollback_import_batch(&mut conn, &shop_id, &batch_id, &actor_user_id, &device_id)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}

#[tauri::command]
pub fn list_import_batches(
    state: State<'_, AppState>,
    shop_id: String,
) -> AppResult<Vec<ImportBatchRecord>> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    migration::list_import_batches(&conn, &shop_id)
}

#[tauri::command]
pub fn export_full_shop_json(
    state: State<'_, AppState>,
    shop_id: String,
    actor_user_id: String,
) -> AppResult<String> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    migration::export_full_shop_json(&conn, &shop_id, &actor_user_id)
}

#[tauri::command]
pub fn get_period_report(
    state: State<'_, AppState>,
    shop_id: String,
    start_date: String,
    end_date: String,
    inactive_days: i64,
) -> AppResult<PeriodReport> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    reports::get_period_report(&conn, &shop_id, &start_date, &end_date, inactive_days)
}

// ---- Core Counter & Ledger Commands (Each mutating tx auto-snapshots immediately!) ----
#[tauri::command]
pub fn get_dashboard_summary(
    state: State<'_, AppState>,
    shop_id: String,
) -> AppResult<DashboardSummary> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    ledger::get_dashboard_summary(&conn, &shop_id)
}

#[tauri::command]
pub fn list_customers_with_balances(
    state: State<'_, AppState>,
    shop_id: String,
    search_query: Option<String>,
    filter: Option<String>,
) -> AppResult<Vec<CustomerBalance>> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    ledger::list_customers_with_balances(
        &conn,
        &shop_id,
        search_query.as_deref(),
        filter.as_deref(),
    )
}

#[tauri::command]
pub fn create_customer(
    state: State<'_, AppState>,
    input: CreateCustomerInput,
) -> AppResult<CustomerBalance> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::create_customer(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn update_customer(
    state: State<'_, AppState>,
    input: UpdateCustomerInput,
) -> AppResult<CustomerBalance> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::update_customer(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn delete_customer(
    state: State<'_, AppState>,
    shop_id: String,
    customer_id: String,
    actor_user_id: String,
) -> AppResult<String> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let _ = backup::create_local_snapshot(&conn, &state.backup_dir);
    let deleted_name = ledger::delete_customer(&mut conn, &shop_id, &customer_id, &actor_user_id)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(deleted_name)
}

#[tauri::command]
pub fn get_customer_balance(
    state: State<'_, AppState>,
    customer_id: String,
) -> AppResult<CustomerBalance> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    ledger::get_customer_balance(&conn, &customer_id)
}

#[tauri::command]
pub fn record_debt(
    state: State<'_, AppState>,
    input: RecordDebtInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::record_debt(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn record_collection(
    state: State<'_, AppState>,
    input: RecordCollectionInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::record_collection(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn record_opening_balance(
    state: State<'_, AppState>,
    input: RecordOpeningBalanceInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::record_opening_balance(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn write_off_small_change(
    state: State<'_, AppState>,
    input: WriteOffSmallChangeInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::write_off_small_change(
        &mut conn,
        &input.shop_id,
        &input.customer_id,
        &input.actor_user_id,
        &input.device_id,
        input.max_abs_kurus,
    )?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn edit_ledger_entry(
    state: State<'_, AppState>,
    input: EditLedgerEntryInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::edit_ledger_entry(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn void_ledger_entry(
    state: State<'_, AppState>,
    input: VoidEntryInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::void_ledger_entry(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(res)
}

#[tauri::command]
pub fn list_customer_ledger(
    state: State<'_, AppState>,
    customer_id: String,
) -> AppResult<Vec<LedgerEntryRecord>> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    ledger::list_customer_ledger(&conn, &customer_id)
}

#[tauri::command]
pub fn upsert_draft(
    state: State<'_, AppState>,
    input: UpsertDraftInput,
) -> AppResult<DraftRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    drafts::upsert_draft(&mut conn, input)
}

#[tauri::command]
pub fn list_recoverable_drafts(state: State<'_, AppState>) -> AppResult<Vec<DraftRecord>> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    drafts::list_recoverable_drafts(&conn)
}

#[tauri::command]
pub fn discard_draft(state: State<'_, AppState>, draft_key: String) -> AppResult<bool> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    drafts::discard_draft(&mut conn, &draft_key)
}

// ---- Backup, Mirror Folder & Restore Commands ----
#[tauri::command]
pub fn create_manual_backup(state: State<'_, AppState>) -> AppResult<String> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let path = backup::create_local_snapshot(&conn, &state.backup_dir)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_local_backups(state: State<'_, AppState>) -> AppResult<Vec<BackupFileInfo>> {
    backup::list_local_backups(&state.backup_dir)
}

#[tauri::command]
pub fn restore_from_backup(
    state: State<'_, AppState>,
    source_backup_path: String,
    actor_user_id: String,
) -> AppResult<String> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::restore_from_backup(
        &mut conn,
        &state.backup_dir,
        &PathBuf::from(source_backup_path),
        &actor_user_id,
    )
}

#[tauri::command]
pub fn get_backup_settings(state: State<'_, AppState>) -> AppResult<BackupSettings> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::get_backup_settings(&conn, &state.backup_dir)
}

#[tauri::command]
pub fn save_backup_settings(
    state: State<'_, AppState>,
    mirror_backup_dir: String,
    owner_whatsapp_phone: String,
) -> AppResult<BackupSettings> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::save_backup_settings(
        &conn,
        &state.backup_dir,
        &mirror_backup_dir,
        &owner_whatsapp_phone,
    )
}

#[tauri::command]
pub fn export_backup_base64(state: State<'_, AppState>) -> AppResult<(String, String)> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::export_backup_base64(&conn, &state.backup_dir)
}

#[tauri::command]
pub fn restore_from_backup_base64(
    state: State<'_, AppState>,
    file_base64: String,
    actor_user_id: String,
) -> AppResult<String> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::restore_from_backup_base64(&mut conn, &state.backup_dir, &file_base64, &actor_user_id)
}

#[tauri::command]
pub fn safe_flush_and_backup(state: State<'_, AppState>) -> AppResult<String> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    let path = backup::save_instant_tx_snapshot(&conn, &state.backup_dir)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn open_whatsapp_target(url: String, mode: String) -> AppResult<String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://web.whatsapp.com/")
        && !trimmed.starts_with("whatsapp://")
    {
        return Err(AppError::Validation(
            "Yalnizca gecerli WhatsApp baglantilari acilabilir".to_string(),
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        if mode == "chrome" {
            let mut candidates = vec![
                r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_string(),
                r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe".to_string(),
            ];
            if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
                candidates.push(format!(r"{}\Google\Chrome\Application\chrome.exe", local_app));
            }
            for chrome_path in candidates {
                if std::path::Path::new(&chrome_path).exists() {
                    Command::new(&chrome_path)
                        .arg(trimmed)
                        .spawn()
                        .map_err(|e| AppError::Validation(format!("Chrome acilamadi: {}", e)))?;
                    return Ok("chrome".to_string());
                }
            }
        }
        // Native ShellExecuteW avoids rundll32/cmd.exe (AV-clean) and preserves '&' in query params
        if !receipt::open_target(trimmed) {
            return Err(AppError::Validation(
                "WhatsApp acilamadi; uygulamanin kurulu oldugundan emin olun.".to_string(),
            ));
        }
        return Ok(mode);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (trimmed, mode);
        Ok("fallback".to_string())
    }
}

#[tauri::command]
pub fn open_backup_folder(state: State<'_, AppState>, custom_dir: Option<String>) -> AppResult<String> {
    let target = custom_dir
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| state.backup_dir.clone());
    let _ = std::fs::create_dir_all(&target);
    let path_str = target.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg(&path_str)
            .spawn();
    }
    Ok(path_str)
}

#[tauri::command]
pub fn detect_cloud_drive_dir() -> AppResult<Option<String>> {
    #[cfg(target_os = "windows")]
    {
        let mut candidates: Vec<PathBuf> = vec![
            PathBuf::from(r"G:\Drive'ım"),
            PathBuf::from(r"G:\My Drive"),
            PathBuf::from(r"H:\Drive'ım"),
            PathBuf::from(r"H:\My Drive"),
        ];
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let p = PathBuf::from(&profile);
            candidates.push(p.join("Google Drive"));
            candidates.push(p.join("OneDrive"));
        }
        for base in candidates {
            if base.exists() && base.is_dir() {
                let target = base.join("VeresiyePro_Yedekler");
                return Ok(Some(target.to_string_lossy().to_string()));
            }
        }
    }
    Ok(None)
}

fn resolve_pdf_output_dir() -> PathBuf {
    resolve_downloads_subdir("VeresiyePro_PDFler")
}

fn resolve_downloads_subdir(name: &str) -> PathBuf {
    let base = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let downloads = base.join("Downloads");
    let target = if downloads.exists() {
        downloads.join(name)
    } else {
        base.join(name)
    };
    let _ = std::fs::create_dir_all(&target);
    target
}

#[tauri::command]
pub fn open_pdf_folder() -> AppResult<String> {
    let target = resolve_pdf_output_dir();
    let path_str = target.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg(&path_str)
            .spawn();
    }
    Ok(path_str)
}

fn sanitize_filename_stem(raw: &str, suffix_to_strip: &str, fallback: &str) -> String {
    let base: String = raw
        .trim()
        .trim_end_matches(suffix_to_strip)
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || "-_. ".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = base.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Converts HTML (with full Turkish UTF-8 & Arabic RTL shaping) into a real `.pdf` file
/// saved in `Downloads\VeresiyePro_PDFler\<filename>.pdf`, records it in `report_archive`,
/// and optionally opens it immediately in the default PDF viewer.
#[tauri::command]
pub async fn save_html_as_pdf(
    state: State<'_, AppState>,
    filename: String,
    html_content: String,
    open_immediately: Option<bool>,
    archive_type: Option<String>,
    archive_title: Option<String>,
) -> AppResult<String> {
    let out_dir = resolve_pdf_output_dir();
    let stem = sanitize_filename_stem(&filename, ".pdf", "VeresiyePro_Ekstre");
    let stem_for_archive = stem.clone();
    let open_now = open_immediately.unwrap_or(false);

    let saved_str = tauri::async_runtime::spawn_blocking(move || -> AppResult<String> {
        let pdf_path = out_dir.join(format!("{}.pdf", stem));

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            use std::process::Command;

            const CREATE_NO_WINDOW: u32 = 0x08000000;

            let tmp_html = std::env::temp_dir().join(format!(
                "veresiye_pdf_{}.html",
                chrono::Utc::now().timestamp_millis()
            ));
            std::fs::write(&tmp_html, html_content.as_bytes())?;

            let mut browsers: Vec<String> = vec![
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe".to_string(),
                r"C:\Program Files\Microsoft\Edge\Application\msedge.exe".to_string(),
                r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_string(),
                r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe".to_string(),
            ];
            if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
                browsers.push(format!(
                    r"{}\Microsoft\Edge\Application\msedge.exe",
                    local_app
                ));
                browsers.push(format!(
                    r"{}\Google\Chrome\Application\chrome.exe",
                    local_app
                ));
            }

            let html_url = format!(
                "file:///{}",
                tmp_html.to_string_lossy().replace('\\', "/")
            );
            let pdf_arg = format!("--print-to-pdf={}", pdf_path.to_string_lossy());

            let mut generated = false;
            for browser in browsers {
                if !std::path::Path::new(&browser).exists() {
                    continue;
                }
                let status = Command::new(&browser)
                    .creation_flags(CREATE_NO_WINDOW)
                    .args([
                        "--headless=new",
                        "--disable-gpu",
                        "--no-pdf-header-footer",
                        &pdf_arg,
                        &html_url,
                    ])
                    .status();
                if status.is_ok()
                    && pdf_path.exists()
                    && std::fs::metadata(&pdf_path)
                        .map(|m| m.len() > 500)
                        .unwrap_or(false)
                {
                    generated = true;
                    break;
                }
                let status_legacy = Command::new(&browser)
                    .creation_flags(CREATE_NO_WINDOW)
                    .args([
                        "--headless",
                        "--disable-gpu",
                        "--no-pdf-header-footer",
                        &pdf_arg,
                        &html_url,
                    ])
                    .status();
                if status_legacy.is_ok()
                    && pdf_path.exists()
                    && std::fs::metadata(&pdf_path)
                        .map(|m| m.len() > 500)
                        .unwrap_or(false)
                {
                    generated = true;
                    break;
                }
            }
            let _ = std::fs::remove_file(&tmp_html);

            if generated {
                if open_now {
                    let _ = receipt::open_file(&pdf_path);
                }
                return Ok(pdf_path.to_string_lossy().to_string());
            }

            let html_fallback = out_dir.join(format!("{}.html", stem));
            std::fs::write(&html_fallback, html_content.as_bytes())?;
            if open_now {
                let _ = receipt::open_file(&html_fallback);
            }
            Ok(html_fallback.to_string_lossy().to_string())
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = open_now;
            let html_fallback = out_dir.join(format!("{}.html", stem));
            std::fs::write(&html_fallback, html_content.as_bytes())?;
            Ok(html_fallback.to_string_lossy().to_string())
        }
    })
    .await
    .map_err(|e| AppError::Validation(format!("PDF islemi hatasi: {e}")))??;

    if let Ok(conn) = state.conn.lock() {
        let rtype = archive_type.unwrap_or_else(|| "customer_pdf".to_string());
        let rtitle = archive_title.unwrap_or(stem_for_archive);
        let _ = reports::record_report_archive(&conn, &rtype, &rtitle, &saved_str);
    }

    Ok(saved_str)
}

/// Arayüzde üretilen .xlsx dosyasını `İndirilenler\\VeresiyePro_Excel` klasörüne yazar,
/// rapor arşivine kaydeder ve isteğe göre Excel'de açar.
#[tauri::command]
pub async fn save_excel_and_open(
    state: State<'_, AppState>,
    filename: String,
    file_base64: String,
    open_immediately: Option<bool>,
    archive_type: Option<String>,
    archive_title: Option<String>,
) -> AppResult<String> {
    let stem = sanitize_filename_stem(&filename, ".xlsx", "VeresiyePro_Excel");
    let stem_for_archive = stem.clone();
    let open_now = open_immediately.unwrap_or(true);

    let path_str = tauri::async_runtime::spawn_blocking(move || -> AppResult<String> {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(file_base64.as_bytes())
            .map_err(|e| AppError::Validation(format!("Excel verisi okunamadı: {e}")))?;
        let path = resolve_downloads_subdir("VeresiyePro_Excel").join(format!("{stem}.xlsx"));
        std::fs::write(&path, bytes)?;
        let p_str = path.to_string_lossy().to_string();
        if open_now && !receipt::open_file(&path) {
            #[cfg(target_os = "windows")]
            {
                let _ = std::process::Command::new("explorer.exe")
                    .arg(format!("/select,{}", p_str))
                    .spawn();
            }
        }
        Ok(p_str)
    })
    .await
    .map_err(|e| AppError::Validation(format!("Excel islemi hatasi: {e}")))??;

    if let Ok(conn) = state.conn.lock() {
        let rtype = archive_type.unwrap_or_else(|| "customer_excel".to_string());
        let rtitle = archive_title.unwrap_or(stem_for_archive);
        let _ = reports::record_report_archive(&conn, &rtype, &rtitle, &path_str);
    }

    Ok(path_str)
}

/// Saves a UTF-8 text file (.json, .csv) reliably into Downloads\VeresiyePro_<subdir>
/// (replaces broken browser `<a download>` in Tauri WebView2).
#[tauri::command]
pub fn save_text_download(
    state: State<'_, AppState>,
    subdir: String,
    filename: String,
    content: String,
    archive_type: Option<String>,
    archive_title: Option<String>,
) -> AppResult<String> {
    let clean_subdir = sanitize_filename_stem(&subdir, "", "VeresiyePro_Dosyalar");
    let clean_name: String = filename
        .trim()
        .chars()
        .map(|c| if c.is_alphanumeric() || "-_. ".contains(c) { c } else { '_' })
        .collect();
    let final_name = if clean_name.is_empty() {
        "veresiye_export.txt".to_string()
    } else {
        clean_name
    };
    let path = resolve_downloads_subdir(&clean_subdir).join(&final_name);
    std::fs::write(&path, content.as_bytes())?;
    let path_str = path.to_string_lossy().to_string();

    if let Some(rtype) = archive_type {
        if let Ok(conn) = state.conn.lock() {
            let rtitle = archive_title.unwrap_or(final_name);
            let _ = reports::record_report_archive(&conn, &rtype, &rtitle, &path_str);
        }
    }

    Ok(path_str)
}

/// Saves a fresh crash-consistent `.db` backup directly to `Downloads\VeresiyePro_Yedekler`.
#[tauri::command]
pub fn save_backup_to_downloads(state: State<'_, AppState>) -> AppResult<String> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let dest_dir = resolve_downloads_subdir("VeresiyePro_Yedekler");
    let saved = backup::save_backup_to_dir(&conn, &state.backup_dir, &dest_dir)?;
    let path_str = saved.to_string_lossy().to_string();
    let title = saved
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("VeresiyePro Yedek (.db)")
        .to_string();
    let _ = reports::record_report_archive(&conn, "backup_db", &title, &path_str);
    Ok(path_str)
}

#[tauri::command]
pub fn open_file_path(path: String) -> AppResult<bool> {
    let p = PathBuf::from(path.trim());
    if !p.exists() || !p.is_file() {
        return Err(AppError::NotFound("Dosya diskte bulunamadi".to_string()));
    }
    Ok(receipt::open_file(&p))
}

#[tauri::command]
pub fn show_in_folder(path: String) -> AppResult<()> {
    let p = PathBuf::from(path.trim());
    #[cfg(target_os = "windows")]
    {
        if p.exists() {
            let _ = std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", p.to_string_lossy()))
                .spawn();
        } else if let Some(parent) = p.parent() {
            let _ = std::process::Command::new("explorer.exe")
                .arg(parent.to_string_lossy().to_string())
                .spawn();
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = p;
    Ok(())
}

#[tauri::command]
pub fn list_report_archive(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> AppResult<Vec<ReportArchiveItem>> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    reports::list_report_archive(&conn, limit.unwrap_or(50))
}

#[tauri::command]
pub fn delete_report_archive_item(state: State<'_, AppState>, id: String) -> AppResult<bool> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    reports::delete_report_archive_item(&conn, &id)
}

#[tauri::command]
pub fn get_shop_settings(state: State<'_, AppState>, shop_id: String) -> AppResult<ShopSettings> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    ledger::get_shop_settings(&conn, &shop_id)
}

#[tauri::command]
pub fn update_shop_settings(
    state: State<'_, AppState>,
    input: UpdateShopSettingsInput,
) -> AppResult<ShopSettings> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let saved = ledger::update_shop_settings(&mut conn, input)?;
    drop(conn);
    backup::trigger_background_snapshot(state.db_path.clone(), state.backup_dir.clone());
    Ok(saved)
}

#[tauri::command]
pub fn mobile_set_enabled(
    state: State<'_, AppState>,
    mobile_state: State<'_, crate::mobile::MobileState>,
    enabled: bool,
) -> AppResult<crate::mobile::MobileAccessInfo> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    crate::mobile::set_enabled(&conn, &mobile_state, enabled)
}

#[tauri::command]
pub fn mobile_set_allow_when_locked(
    state: State<'_, AppState>,
    mobile_state: State<'_, crate::mobile::MobileState>,
    allow: bool,
) -> AppResult<crate::mobile::MobileAccessInfo> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    crate::mobile::set_allow_when_locked(&conn, &mobile_state, allow)
}

#[tauri::command(async)]
pub fn list_printers() -> AppResult<Vec<PrinterInfo>> {
    receipt::list_printers().map_err(AppError::Printer)
}

/// Fişi önizleme açmadan doğrudan seçili yazıcıya gönderir.
#[tauri::command(async)]
pub fn print_receipt(printer: String, title: String, lines: Vec<ReceiptLine>) -> AppResult<()> {
    receipt::print_receipt(&printer, &title, &lines).map_err(AppError::Printer)
}

#[tauri::command]
pub fn mobile_access_info(
    state: State<'_, crate::mobile::MobileState>,
) -> AppResult<crate::mobile::MobileAccessInfo> {
    crate::mobile::access_info(&state)
}

#[tauri::command(async)]
pub fn mobile_allow_firewall() -> AppResult<()> {
    crate::mobile::allow_firewall()
}

/// Eski telefonların erişimini keser; yeni QR kod gerekir.
#[tauri::command]
pub fn mobile_reset_token(
    state: State<'_, crate::mobile::MobileState>,
) -> AppResult<crate::mobile::MobileAccessInfo> {
    crate::mobile::reset_token(&state)?;
    crate::mobile::access_info(&state)
}
