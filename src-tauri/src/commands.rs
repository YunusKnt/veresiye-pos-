use std::path::PathBuf;
use tauri::State;

use crate::auth::{
    self, AuthSessionView, CreateCashierInput, LoginPasswordInput, UnlockPinInput,
};
use crate::backup::{self, BackupFileInfo};
use crate::db::{verify_crash_safety_pragmas, AppState};
use crate::drafts;
use crate::error::{AppError, AppResult};
use crate::ledger;
use crate::migration::{
    self, CommitImportInput, CommitImportResult, ImportBatchRecord, RollbackImportResult,
};
use crate::models::{
    CreateCustomerInput, CustomerBalance, DashboardSummary, DbHealthStatus, DraftRecord,
    EditLedgerEntryInput,
    LedgerEntryRecord, RecordCollectionInput, RecordDebtInput, RecordOpeningBalanceInput,
    SessionContext, UpdateCustomerInput, UpsertDraftInput, UserSummary, VoidEntryInput,
    WriteOffSmallChangeInput,
};
use crate::reports::{self, PeriodReport};
use crate::sync::{self, SyncConfigInput, SyncRunResult, SyncStatusInfo};


/// Her başarılı yazma işleminden sonra "son işlem" yedeğini yeniler (hata asıl işlemi bozmaz).
fn snapshot_after_write(state: &AppState, conn: &rusqlite::Connection) {
    let extra = backup::extra_backup_dir(conn);
    let _ = backup::write_last_op_backup(
        conn,
        &state.backup_dir,
        state.mirror_dir.as_deref(),
        extra.as_deref(),
    );
}

macro_rules! with_snapshot {
    ($state:expr, $conn:expr, $call:expr) => {{
        let res = $call;
        if res.is_ok() {
            snapshot_after_write(&$state, &$conn);
        }
        res
    }};
}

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

// ---- Phase 3 Auth Commands ----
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

// ---- Phase 3 Cloud Sync Commands ----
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

// ---- Phase 4 Migration & Reporting Commands ----
#[tauri::command]
pub fn commit_import_batch(
    state: State<'_, AppState>,
    input: CommitImportInput,
) -> AppResult<CommitImportResult> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    with_snapshot!(state, conn, migration::commit_import_batch(&mut conn, input))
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
    with_snapshot!(
        state,
        conn,
        migration::rollback_import_batch(&mut conn, &shop_id, &batch_id, &actor_user_id, &device_id)
    )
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

// ---- Core Counter & Ledger Commands ----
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
    with_snapshot!(state, conn, ledger::create_customer(&mut conn, input))
}

#[tauri::command]
pub fn update_customer(
    state: State<'_, AppState>,
    input: UpdateCustomerInput,
) -> AppResult<CustomerBalance> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    with_snapshot!(state, conn, ledger::update_customer(&mut conn, input))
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
    with_snapshot!(state, conn, ledger::record_debt(&mut conn, input))
}

#[tauri::command]
pub fn record_collection(
    state: State<'_, AppState>,
    input: RecordCollectionInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    with_snapshot!(state, conn, ledger::record_collection(&mut conn, input))
}

#[tauri::command]
pub fn record_opening_balance(
    state: State<'_, AppState>,
    input: RecordOpeningBalanceInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    with_snapshot!(state, conn, ledger::record_opening_balance(&mut conn, input))
}

#[tauri::command]
pub fn write_off_small_change(
    state: State<'_, AppState>,
    input: WriteOffSmallChangeInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    with_snapshot!(
        state,
        conn,
        ledger::write_off_small_change(
            &mut conn,
            &input.shop_id,
            &input.customer_id,
            &input.actor_user_id,
            &input.device_id,
            input.max_abs_kurus,
        )
    )
}

#[tauri::command]
pub fn void_ledger_entry(
    state: State<'_, AppState>,
    input: VoidEntryInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    with_snapshot!(state, conn, ledger::void_ledger_entry(&mut conn, input))
}

/// Geçmiş bir borç/tahsilatı düzenler (D tuşu): eski kayıt iptal ile ters çevrilir,
/// yeni tutar orijinal tarihle "[DÜZENLENDİ]" etiketiyle eklenir. Yalnızca Admin.
#[tauri::command]
pub fn edit_ledger_entry(
    state: State<'_, AppState>,
    input: EditLedgerEntryInput,
) -> AppResult<LedgerEntryRecord> {
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    with_snapshot!(state, conn, ledger::edit_ledger_entry(&mut conn, input))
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

// ---- Phase 5 Backup & Restore Commands ----
#[tauri::command]
pub fn create_manual_backup(state: State<'_, AppState>) -> AppResult<String> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let path = backup::backup_now(&conn, &state.backup_dir, state.mirror_dir.as_deref())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn export_backup_base64(state: State<'_, AppState>) -> AppResult<(String, String)> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::export_backup_base64(&conn, &state.backup_dir, state.mirror_dir.as_deref())
}

#[tauri::command]
pub fn get_backup_status(state: State<'_, AppState>) -> AppResult<backup::BackupStatus> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::backup_status(&conn, &state.backup_dir, state.mirror_dir.as_deref())
}

#[tauri::command]
pub fn get_extra_backup_dir(state: State<'_, AppState>) -> AppResult<String> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    Ok(backup::extra_backup_dir(&conn)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default())
}

#[tauri::command]
pub fn set_extra_backup_dir(state: State<'_, AppState>, dir: String) -> AppResult<()> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::set_extra_backup_dir(&conn, &dir)
}

#[tauri::command]
pub fn list_local_backups(state: State<'_, AppState>) -> AppResult<Vec<BackupFileInfo>> {
    let extra = {
        let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
        backup::extra_backup_dir(&conn)
    };
    let mut all = backup::list_local_backups(&state.backup_dir)?;
    if let Some(x) = extra.as_deref() {
        for b in backup::list_local_backups(x).unwrap_or_default() {
            if !all.iter().any(|y| y.filename == b.filename) {
                all.push(b);
            }
        }
    }
    if let Some(m) = state.mirror_dir.as_deref() {
        for b in backup::list_local_backups(m).unwrap_or_default() {
            if !all.iter().any(|x| x.filename == b.filename) {
                all.push(b);
            }
        }
    }
    all.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(all)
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


// ---- Google Drive ----
#[tauri::command]
pub fn gdrive_status(state: State<'_, AppState>) -> AppResult<crate::gdrive::GDriveStatus> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    Ok(crate::gdrive::status(&conn))
}

#[tauri::command]
pub fn gdrive_start_auth() -> AppResult<String> {
    crate::gdrive::start_auth()
}

#[tauri::command]
pub async fn gdrive_finish_auth(state: State<'_, AppState>) -> AppResult<crate::gdrive::GDriveStatus> {
    let (code, verifier, port) =
        tauri::async_runtime::spawn_blocking(crate::gdrive::wait_for_code)
            .await
            .map_err(|e| AppError::Validation(e.to_string()))??;
    let (access, refresh) = crate::gdrive::exchange_code(&code, &verifier, port).await?;
    let email = crate::gdrive::fetch_email(&access).await;
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    crate::gdrive::save_connection(&conn, &refresh, email.as_deref())?;
    Ok(crate::gdrive::status(&conn))
}

#[tauri::command]
pub fn gdrive_disconnect(state: State<'_, AppState>) -> AppResult<()> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    crate::gdrive::disconnect(&conn)
}

/// En yeni yerel yedeği Drive'a yükler.
#[tauri::command]
pub async fn gdrive_upload_latest(state: State<'_, AppState>) -> AppResult<()> {
    let latest = backup::list_local_backups(&state.backup_dir)?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::NotFound("Yedek yok".to_string()))?;
    crate::gdrive::upload_file(&state.conn, &PathBuf::from(latest.path)).await
}

#[tauri::command]
pub async fn gdrive_list_backups(state: State<'_, AppState>) -> AppResult<Vec<crate::gdrive::DriveBackup>> {
    crate::gdrive::list_backups(&state.conn).await
}

/// Drive yedeğini indirir; dönen yol `restore_from_backup`'a verilir.
#[tauri::command]
pub async fn gdrive_download_backup(
    state: State<'_, AppState>,
    file_id: String,
    name: String,
) -> AppResult<String> {
    let dir = state.backup_dir.join("drive_indirilen");
    let p = crate::gdrive::download_backup(&state.conn, &file_id, &name, &dir).await?;
    Ok(p.to_string_lossy().to_string())
}

/// Kullanıcının seçtiği yedek dosyasından (base64) geri yükler.
#[tauri::command]
pub fn restore_from_upload(
    state: State<'_, AppState>,
    data_b64: String,
    actor_user_id: String,
) -> AppResult<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let bytes = STANDARD
        .decode(data_b64.trim())
        .map_err(|e| AppError::Validation(format!("Dosya okunamadi: {}", e)))?;
    if bytes.len() < 100 || &bytes[..15] != b"SQLite format 3" {
        return Err(AppError::Validation(
            "Bu dosya bir VeresiyePro yedegi (SQLite) degil".to_string(),
        ));
    }
    let dir = state.backup_dir.join("drive_indirilen");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(format!(
        "secilen_{}.db",
        chrono::Utc::now().format("%Y%m%d_%H%M%S")
    ));
    std::fs::write(&path, &bytes)?;
    let mut conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    backup::restore_from_backup(&mut conn, &state.backup_dir, &path, &actor_user_id)
}

#[tauri::command]
pub fn get_backup_summary(path: String) -> AppResult<backup::BackupSummary> {
    backup::summarize_backup(&PathBuf::from(path))
}

/// Seçilen dosyayı (base64) doğrular ve geçici yedek klasörüne yazar; yolunu döndürür.
#[tauri::command]
pub fn stage_uploaded_backup(state: State<'_, AppState>, data_b64: String) -> AppResult<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let bytes = STANDARD
        .decode(data_b64.trim())
        .map_err(|e| AppError::Validation(format!("Dosya okunamadi: {}", e)))?;
    if bytes.len() < 100 || &bytes[..15] != b"SQLite format 3" {
        return Err(AppError::Validation(
            "Bu dosya bir VeresiyePro yedegi (SQLite) degil".to_string(),
        ));
    }
    let dir = state.backup_dir.join("drive_indirilen");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(format!("secilen_{}.db", chrono::Utc::now().format("%Y%m%d_%H%M%S")));
    std::fs::write(&path, &bytes)?;
    Ok(path.to_string_lossy().to_string())
}

// ---- WhatsApp özet numarası (işletme sahibinin kendi telefonu) ----
#[tauri::command]
pub fn get_owner_whatsapp(state: State<'_, AppState>) -> AppResult<String> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    Ok(conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'owner_whatsapp'",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap_or_default())
}

#[tauri::command]
pub fn set_owner_whatsapp(state: State<'_, AppState>, phone: String) -> AppResult<()> {
    let conn = state.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let now = crate::db::now_iso8601();
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('owner_whatsapp', ?1, ?2)",
        rusqlite::params![phone.trim(), now],
    )?;
    Ok(())
}

/// Terkon Veresiye 5 yedeğini (.exa) çözer ve müşteri/bakiye önizlemesi döndürür (veritabanına yazmaz).
#[tauri::command]
pub fn read_exa_backup(bytes: Vec<u8>) -> AppResult<crate::exa::ExaPreview> {
    crate::exa::read_exa(&bytes)
}
