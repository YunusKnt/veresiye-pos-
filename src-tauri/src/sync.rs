use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::now_iso8601;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncConfigInput {
    pub shop_id: String,
    pub supabase_url: String,
    pub supabase_anon_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncStatusInfo {
    pub status: String, // "synced" | "offline" | "syncing" | "error"
    pub pending_count: i64,
    pub last_synced_at: Option<String>,
    pub last_error: Option<String>,
    pub is_configured: bool,
    pub supabase_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncRunResult {
    pub pushed_count: usize,
    pub pulled_customers: usize,
    pub pulled_ledger_entries: usize,
    pub status: SyncStatusInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteCustomerPayload {
    pub id: String,
    pub shop_id: String,
    pub full_name: String,
    pub nickname: String,
    pub phone: String,
    pub address: String,
    pub note: String,
    pub credit_limit_kurus: i64,
    pub due_days: i64,
    pub status: String,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteLedgerEntryPayload {
    pub id: String,
    pub shop_id: String,
    pub customer_id: String,
    pub entry_type: String,
    pub signed_amount_kurus: i64,
    pub payment_method: Option<String>,
    pub note: String,
    pub reverses_entry_id: Option<String>,
    pub import_batch_id: Option<String>,
    pub created_by: String,
    pub device_id: String,
    pub created_at: String,
}

pub fn configure_cloud_sync(conn: &mut Connection, input: SyncConfigInput) -> AppResult<SyncStatusInfo> {
    let url = input.supabase_url.trim().trim_end_matches('/').to_string();
    let key = input.supabase_anon_key.trim().to_string();
    let now = now_iso8601();

    conn.execute(
        "INSERT INTO sync_state (shop_id, supabase_url, supabase_anon_key, last_pulled_cursor, status, updated_at)
         VALUES (?1, ?2, ?3, '1970-01-01T00:00:00Z', 'offline', ?4)
         ON CONFLICT(shop_id) DO UPDATE SET
            supabase_url = excluded.supabase_url,
            supabase_anon_key = excluded.supabase_anon_key,
            updated_at = excluded.updated_at",
        params![input.shop_id, url, key, now],
    )?;

    get_sync_status(conn, &input.shop_id)
}

pub fn get_sync_status(conn: &Connection, shop_id: &str) -> AppResult<SyncStatusInfo> {
    let pending_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM outbox_events WHERE shop_id = ?1 AND sync_status IN ('pending', 'failed')",
        params![shop_id],
        |row| row.get(0),
    )?;

    let row: Option<(String, String, Option<String>, String, Option<String>)> = conn
        .query_row(
            "SELECT supabase_url, supabase_anon_key, last_synced_at, status, last_error
             FROM sync_state WHERE shop_id = ?1",
            params![shop_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;

    let (url, key, last_synced_at, raw_status, last_error) = row.unwrap_or_else(|| {
        (String::new(), String::new(), None, "offline".to_string(), None)
    });

    let is_configured = !url.is_empty() && !key.is_empty();
    let effective_status = if !is_configured {
        "offline".to_string()
    } else if raw_status == "error" {
        "error".to_string()
    } else if pending_count > 0 && raw_status != "syncing" {
        "offline".to_string()
    } else {
        raw_status
    };

    Ok(SyncStatusInfo {
        status: effective_status,
        pending_count,
        last_synced_at,
        last_error,
        is_configured,
        supabase_url: url,
    })
}

/// Conflict-safe idempotent merge of remote updates into local SQLite.
/// - Customers: timestamp-guarded upsert (`excluded.updated_at >= customers.updated_at`), NEVER touches balances.
/// - Ledger entries: `INSERT OR IGNORE` on UUIDv7 primary key so multi-device entries merge cleanly with zero double-count.
pub fn apply_remote_pull_batch(
    conn: &mut Connection,
    shop_id: &str,
    customers: &[RemoteCustomerPayload],
    entries: &[RemoteLedgerEntryPayload],
    new_cursor: &str,
) -> AppResult<(usize, usize)> {
    let tx = conn.transaction()?;
    let mut merged_customers = 0usize;
    let mut merged_entries = 0usize;

    for c in customers {
        let affected = tx.execute(
            "INSERT INTO customers (id, shop_id, full_name, nickname, phone, address, note, credit_limit_kurus, due_days, status, created_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
                full_name = excluded.full_name,
                nickname = excluded.nickname,
                phone = excluded.phone,
                address = excluded.address,
                note = excluded.note,
                credit_limit_kurus = excluded.credit_limit_kurus,
                due_days = excluded.due_days,
                status = excluded.status,
                updated_at = excluded.updated_at
             WHERE excluded.updated_at >= customers.updated_at",
            params![
                c.id,
                c.shop_id,
                c.full_name,
                c.nickname,
                c.phone,
                c.address,
                c.note,
                c.credit_limit_kurus,
                c.due_days,
                c.status,
                c.created_by,
                c.created_at,
                c.updated_at
            ],
        )?;
        merged_customers += affected;
    }

    for le in entries {
        let affected = tx.execute(
            "INSERT OR IGNORE INTO ledger_entries
             (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                le.id,
                le.shop_id,
                le.customer_id,
                le.entry_type,
                le.signed_amount_kurus,
                le.payment_method,
                le.note,
                le.reverses_entry_id,
                le.import_batch_id,
                le.created_by,
                le.device_id,
                le.created_at
            ],
        )?;
        merged_entries += affected;
    }

    let now = now_iso8601();
    tx.execute(
        "UPDATE sync_state
         SET last_pulled_cursor = ?1, last_synced_at = ?2, status = 'synced', last_error = NULL, updated_at = ?2
         WHERE shop_id = ?3",
        params![new_cursor, now, shop_id],
    )?;

    tx.commit()?;
    Ok((merged_customers, merged_entries))
}

/// Runs a full push-then-pull sync cycle against Supabase PostgREST.
/// Gracefully records 'offline' or 'error' without touching local SQLite data on network failure.
pub async fn run_sync_cycle(
    conn_mutex: &std::sync::Mutex<Connection>,
    shop_id: &str,
) -> AppResult<SyncRunResult> {
    let (url, anon_key, cursor, pending_rows): (String, String, String, Vec<(String, String, String)>) = {
        let conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
        let cfg: Option<(String, String, String)> = conn
            .query_row(
                "SELECT supabase_url, supabase_anon_key, last_pulled_cursor FROM sync_state WHERE shop_id = ?1",
                params![shop_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        let Some((u, k, cur)) = cfg else {
            let status = get_sync_status(&conn, shop_id)?;
            return Ok(SyncRunResult {
                pushed_count: 0,
                pulled_customers: 0,
                pulled_ledger_entries: 0,
                status,
            });
        };

        if u.is_empty() || k.is_empty() {
            let status = get_sync_status(&conn, shop_id)?;
            return Ok(SyncRunResult {
                pushed_count: 0,
                pulled_customers: 0,
                pulled_ledger_entries: 0,
                status,
            });
        }

        let mut stmt = conn.prepare(
            "SELECT id, entity_type, payload_json
             FROM outbox_events
             WHERE shop_id = ?1 AND sync_status IN ('pending', 'failed')
             ORDER BY created_at ASC
             LIMIT 100",
        )?;
        let rows = stmt
            .query_map(params![shop_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<Vec<_>, _>>()?;

        (u, k, cur, rows)
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| AppError::Validation(format!("HTTP istemci hatasi: {}", e)))?;

    // 1. PUSH pending outbox events
    let mut pushed_count = 0usize;
    for (event_id, entity_type, payload_json) in pending_rows {
        let (table, prefer) = match entity_type.as_str() {
            "customer" => ("customers", "resolution=merge-duplicates"),
            "ledger_entry" => ("ledger_entries", "resolution=ignore-duplicates"),
            "import_batch" => ("import_batches", "resolution=ignore-duplicates"),
            _ => continue,
        };

        let mut body: Value = serde_json::from_str(&payload_json)?;
        // Strip nested `items` array for main ledger_entries PostgREST insert
        if entity_type == "ledger_entry" {
            if let Some(obj) = body.as_object_mut() {
                obj.remove("items");
            }
        }

        let resp = client
            .post(format!("{}/rest/v1/{}", url, table))
            .header("apikey", &anon_key)
            .header("Authorization", format!("Bearer {}", anon_key))
            .header("Prefer", prefer)
            .json(&body)
            .send()
            .await;

        let conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
        match resp {
            Ok(r) if r.status().is_success() => {
                conn.execute(
                    "UPDATE outbox_events SET sync_status = 'synced', synced_at = ?1, last_error = NULL WHERE id = ?2",
                    params![now_iso8601(), event_id],
                )?;
                pushed_count += 1;
            }
            Ok(r) => {
                let err_text = format!("HTTP {}", r.status());
                conn.execute(
                    "UPDATE outbox_events SET sync_status = 'failed', retry_count = retry_count + 1, last_error = ?1 WHERE id = ?2",
                    params![err_text, event_id],
                )?;
                conn.execute(
                    "UPDATE sync_state SET status = 'error', last_error = ?1, updated_at = ?2 WHERE shop_id = ?3",
                    params![err_text, now_iso8601(), shop_id],
                )?;
                let status = get_sync_status(&conn, shop_id)?;
                return Ok(SyncRunResult {
                    pushed_count,
                    pulled_customers: 0,
                    pulled_ledger_entries: 0,
                    status,
                });
            }
            Err(e) => {
                // Network unreachable -> stay cleanly in 'offline' mode
                conn.execute(
                    "UPDATE sync_state SET status = 'offline', last_error = ?1, updated_at = ?2 WHERE shop_id = ?3",
                    params![format!("Baglanti yok: {}", e), now_iso8601(), shop_id],
                )?;
                let status = get_sync_status(&conn, shop_id)?;
                return Ok(SyncRunResult {
                    pushed_count,
                    pulled_customers: 0,
                    pulled_ledger_entries: 0,
                    status,
                });
            }
        }
    }

    // 2. PULL remote updates after cursor
    let cust_resp = client
        .get(format!(
            "{}/rest/v1/customers?shop_id=eq.{}&updated_at=gt.{}&order=updated_at.asc",
            url, shop_id, cursor
        ))
        .header("apikey", &anon_key)
        .header("Authorization", format!("Bearer {}", anon_key))
        .send()
        .await;

    let ledger_resp = client
        .get(format!(
            "{}/rest/v1/ledger_entries?shop_id=eq.{}&created_at=gt.{}&order=created_at.asc",
            url, shop_id, cursor
        ))
        .header("apikey", &anon_key)
        .header("Authorization", format!("Bearer {}", anon_key))
        .send()
        .await;

    let (remote_customers, remote_entries) = match (cust_resp, ledger_resp) {
        (Ok(cr), Ok(lr)) if cr.status().is_success() && lr.status().is_success() => {
            let cs: Vec<RemoteCustomerPayload> = cr.json().await.unwrap_or_default();
            let ls: Vec<RemoteLedgerEntryPayload> = lr.json().await.unwrap_or_default();
            (cs, ls)
        }
        _ => {
            let conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
            conn.execute(
                "UPDATE sync_state SET status = 'offline', updated_at = ?1 WHERE shop_id = ?2",
                params![now_iso8601(), shop_id],
            )?;
            let status = get_sync_status(&conn, shop_id)?;
            return Ok(SyncRunResult {
                pushed_count,
                pulled_customers: 0,
                pulled_ledger_entries: 0,
                status,
            });
        }
    };

    let new_cursor = now_iso8601();
    let mut conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
    let (pulled_customers, pulled_ledger_entries) = apply_remote_pull_batch(
        &mut conn,
        shop_id,
        &remote_customers,
        &remote_entries,
        &new_cursor,
    )?;
    let status = get_sync_status(&conn, shop_id)?;

    Ok(SyncRunResult {
        pushed_count,
        pulled_customers,
        pulled_ledger_entries,
        status,
    })
}
