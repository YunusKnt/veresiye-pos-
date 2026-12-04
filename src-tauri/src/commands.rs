use std::path::PathBuf;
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
    CreateCustomerInput, CustomerBalance, DashboardSummary, DbHealthStatus, DraftRecord, EditLedgerEntryInput,
    LedgerEntryRecord, RecordCollectionInput, RecordDebtInput, RecordOpeningBalanceInput,
    SessionContext, UpdateCustomerInput, UpsertDraftInput, UserSummary, VoidEntryInput,
    WriteOffSmallChangeInput,
};
use crate::reports::{self, PeriodReport};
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
pub fn restore_cached_session(state: State<'_, AppState>) -> AppResult<Option<AuthSessionView>> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::restore_cached_session(&conn)
}

#[tauri::command]
pub fn login_with_password(
    state: State<'_, AppState>,
    input: LoginPasswordInput,
) -> AppResult<AuthSessionView> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::login_with_password(&mut conn, input)
}

#[tauri::command]
pub fn unlock_with_pin(
    state: State<'_, AppState>,
    input: UnlockPinInput,
) -> AppResult<AuthSessionView> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::unlock_with_pin(&mut conn, input)
}

#[tauri::command]
pub fn logout(state: State<'_, AppState>) -> AppResult<()> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    auth::logout(&mut conn)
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
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}

#[tauri::command]
pub fn update_customer(
    state: State<'_, AppState>,
    input: UpdateCustomerInput,
) -> AppResult<CustomerBalance> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::update_customer(&mut conn, input)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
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
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}

#[tauri::command]
pub fn record_collection(
    state: State<'_, AppState>,
    input: RecordCollectionInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::record_collection(&mut conn, input)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}

#[tauri::command]
pub fn record_opening_balance(
    state: State<'_, AppState>,
    input: RecordOpeningBalanceInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::record_opening_balance(&mut conn, input)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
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
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}

#[tauri::command]
pub fn edit_ledger_entry(
    state: State<'_, AppState>,
    input: EditLedgerEntryInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::edit_ledger_entry(&mut conn, input)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
    Ok(res)
}

#[tauri::command]
pub fn void_ledger_entry(
    state: State<'_, AppState>,
    input: VoidEntryInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let res = ledger::void_ledger_entry(&mut conn, input)?;
    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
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
                        .arg(&url)
                        .spawn()
                        .map_err(|e| AppError::Validation(format!("Chrome acilamadi: {}", e)))?;
                    return Ok("chrome".to_string());
                }
            }
        }
        // For "app" (whatsapp://send?...) or fallback if Chrome not installed
        Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| AppError::Validation(format!("WhatsApp acilamadi: {}", e)))?;
        return Ok(mode);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (url, mode);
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

#[tauri::command]
pub fn open_pdf_folder() -> AppResult<String> {
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        let docs = base.join("Documents");
        let target = if docs.exists() {
            docs.join("VeresiyePro_PDFler")
        } else {
            base.join("VeresiyePro_PDFler")
        };
        let _ = std::fs::create_dir_all(&target);
        let path_str = target.to_string_lossy().to_string();
        let _ = std::process::Command::new("explorer.exe")
            .arg(&path_str)
            .spawn();
        return Ok(path_str);
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok("Documents/VeresiyePro_PDFler".to_string())
    }
}
