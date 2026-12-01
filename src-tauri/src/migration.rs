use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::db::{new_uuid_v7, now_iso8601};
use crate::error::{AppError, AppResult};
use crate::models::UserRole;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DuplicateStrategy {
    Merge,
    Skip,
    CreateNew,
}

/// Kaynak programdan (ör. Veresiye 5) gelen tek bir geçmiş hareket.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportHistoryEntry {
    /// "borc" | "tahsilat" | "devir"
    pub entry_type: String,
    pub signed_amount_kurus: i64,
    pub note: String,
    /// Orijinal işlem zamanı (RFC 3339, UTC).
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ImportRowInput {
    pub full_name: String,
    pub nickname: Option<String>,
    pub phone: Option<String>,
    pub address: Option<String>,
    pub note: Option<String>,
    pub balance_kurus: i64,
    #[serde(default)]
    pub credit_limit_kurus: Option<i64>,
    #[serde(default)]
    pub archived: Option<bool>,
    #[serde(default)]
    pub customer_created_at: Option<String>,
    /// Doluysa devir bakiyesi yerine bu hareketler tek tek işlenir.
    #[serde(default)]
    pub history: Option<Vec<ImportHistoryEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitImportInput {
    pub shop_id: String,
    pub source_filename: String,
    pub duplicate_strategy: DuplicateStrategy,
    pub rows: Vec<ImportRowInput>,
    pub actor_user_id: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportBatchRecord {
    pub id: String,
    pub shop_id: String,
    pub source_filename: String,
    pub row_count: i64,
    pub rolled_back_at: Option<String>,
    pub created_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitImportResult {
    pub batch: ImportBatchRecord,
    pub created_customers: usize,
    pub merged_customers: usize,
    pub skipped_rows: usize,
    pub ledger_entries_created: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollbackImportResult {
    pub batch_id: String,
    pub reversed_entries: usize,
}

fn check_admin(conn: &Connection, user_id: &str) -> AppResult<()> {
    let role_str: Option<String> = conn
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![user_id],
            |row| row.get(0),
        )
        .optional()?;
    match role_str.as_deref().and_then(UserRole::from_str) {
        Some(UserRole::Admin) => Ok(()),
        _ => Err(AppError::Forbidden(
            "Bu islem yalnizca Isletme Sahibi (Admin) yetkisi gerektirir".to_string(),
        )),
    }
}

/// Imports validated rows atomically, labeling opening balances as
/// "Devir Bakiyesi (İçe Aktarım)" grouped by `import_batch_id` for 1-click rollback.
pub fn commit_import_batch(
    conn: &mut Connection,
    input: CommitImportInput,
) -> AppResult<CommitImportResult> {
    if input.rows.is_empty() {
        return Err(AppError::Validation("Ice aktarilacak satir bulunamadi".to_string()));
    }

    let batch_id = new_uuid_v7();
    let now = now_iso8601();
    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO import_batches (id, shop_id, source_filename, row_count, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            batch_id,
            input.shop_id,
            input.source_filename.trim(),
            input.rows.len() as i64,
            input.actor_user_id,
            now
        ],
    )?;

    let mut created_customers = 0usize;
    let mut merged_customers = 0usize;
    let mut skipped_rows = 0usize;
    let mut ledger_entries_created = 0usize;
    let mut batch_customer_ids: std::collections::HashSet<String> = std::collections::HashSet::new();

    for row in &input.rows {
        let name = row.full_name.trim();
        if name.is_empty() {
            skipped_rows += 1;
            continue;
        }
        let phone = row.phone.as_deref().unwrap_or("").trim();
        let nickname = row.nickname.as_deref().unwrap_or("").trim();
        let address = row.address.as_deref().unwrap_or("").trim();
        let note = row.note.as_deref().unwrap_or("").trim();

        // Check existing customer by phone (if non-empty) or case-insensitive name
        let existing_id: Option<String> = if !phone.is_empty() {
            tx.query_row(
                "SELECT id FROM customers WHERE shop_id = ?1 AND (phone = ?2 OR LOWER(full_name) = LOWER(?3)) LIMIT 1",
                params![input.shop_id, phone, name],
                |r| r.get(0),
            )
            .optional()?
        } else {
            tx.query_row(
                "SELECT id FROM customers WHERE shop_id = ?1 AND LOWER(full_name) = LOWER(?2) LIMIT 1",
                params![input.shop_id, name],
                |r| r.get(0),
            )
            .optional()?
        };

        let has_history = row.history.as_ref().is_some_and(|h| !h.is_empty());
        // Aynı dosyadaki aynı adlı iki ayrı kart (geçmişli aktarım) birleştirilmez / atlanmaz.
        let existing_id = match existing_id {
            Some(id) if has_history && batch_customer_ids.contains(&id) => None,
            other => other,
        };
        let target_customer_id = match (existing_id, &input.duplicate_strategy) {
            // Geçmişi olan satır, zaten var olan cariye ikinci kez eklenirse hareketler çiftlenir.
            (Some(_), _) if has_history && !matches!(input.duplicate_strategy, DuplicateStrategy::CreateNew) => {
                skipped_rows += 1;
                continue;
            }
            (Some(_), DuplicateStrategy::Skip) => {
                skipped_rows += 1;
                continue;
            }
            (Some(cid), DuplicateStrategy::Merge) => {
                merged_customers += 1;
                cid
            }
            _ => {
                let cid = new_uuid_v7();
                let limit = row.credit_limit_kurus.unwrap_or(0).max(0);
                let status = if row.archived.unwrap_or(false) { "arsiv" } else { "aktif" };
                let created = row.customer_created_at.clone().unwrap_or_else(|| now.clone());
                tx.execute(
                    "INSERT INTO customers (id, shop_id, full_name, nickname, phone, address, note, credit_limit_kurus, due_days, status, created_by, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 30, ?9, ?10, ?11, ?12)",
                    params![cid, input.shop_id, name, nickname, phone, address, note, limit, status, input.actor_user_id, created, now],
                )?;
                tx.execute(
                    "INSERT INTO outbox_events (id, shop_id, entity_type, entity_id, operation, payload_json, sync_status, retry_count, created_at)
                     VALUES (?1, ?2, 'customer', ?3, 'upsert', ?4, 'pending', 0, ?5)",
                    params![
                        new_uuid_v7(),
                        input.shop_id,
                        cid,
                        json!({
                            "id": cid,
                            "shop_id": input.shop_id,
                            "full_name": name,
                            "nickname": nickname,
                            "phone": phone,
                            "address": address,
                            "note": note,
                            "credit_limit_kurus": limit,
                            "due_days": 30,
                            "status": status,
                            "created_by": input.actor_user_id,
                            "created_at": created,
                            "updated_at": now
                        })
                        .to_string(),
                        now
                    ],
                )?;
                created_customers += 1;
                batch_customer_ids.insert(cid.clone());
                cid
            }
        };

        if has_history {
            for h in row.history.as_ref().into_iter().flatten() {
                let (etype, method): (&str, Option<&str>) = match h.entry_type.as_str() {
                    "borc" if h.signed_amount_kurus > 0 => ("borc", None),
                    "tahsilat" if h.signed_amount_kurus < 0 => ("tahsilat", Some("nakit")),
                    _ if h.signed_amount_kurus != 0 => ("devir", None),
                    _ => continue,
                };
                let entry_id = new_uuid_v7();
                tx.prepare_cached(
                    "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?10, ?11)",
                )?
                .execute(params![
                    entry_id,
                    input.shop_id,
                    target_customer_id,
                    etype,
                    h.signed_amount_kurus,
                    method,
                    h.note,
                    batch_id,
                    input.actor_user_id,
                    input.device_id,
                    h.created_at
                ])?;
                tx.prepare_cached(
                    "INSERT INTO outbox_events (id, shop_id, entity_type, entity_id, operation, payload_json, sync_status, retry_count, created_at)
                     VALUES (?1, ?2, 'ledger_entry', ?3, 'append', ?4, 'pending', 0, ?5)",
                )?
                .execute(params![
                    new_uuid_v7(),
                    input.shop_id,
                    entry_id,
                    json!({
                        "id": entry_id,
                        "shop_id": input.shop_id,
                        "customer_id": target_customer_id,
                        "entry_type": etype,
                        "signed_amount_kurus": h.signed_amount_kurus,
                        "payment_method": method,
                        "note": h.note,
                        "import_batch_id": batch_id,
                        "created_by": input.actor_user_id,
                        "device_id": input.device_id,
                        "created_at": h.created_at
                    })
                    .to_string(),
                    now
                ])?;
                ledger_entries_created += 1;
            }
        } else if row.balance_kurus != 0 {
            let entry_id = new_uuid_v7();
            let entry_note = if note.is_empty() {
                "Devir Bakiyesi (İçe Aktarım)".to_string()
            } else {
                format!("Devir Bakiyesi (İçe Aktarım) — {}", note)
            };

            tx.execute(
                "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
                 VALUES (?1, ?2, ?3, 'devir', ?4, NULL, ?5, NULL, ?6, ?7, ?8, ?9)",
                params![
                    entry_id,
                    input.shop_id,
                    target_customer_id,
                    row.balance_kurus,
                    entry_note,
                    batch_id,
                    input.actor_user_id,
                    input.device_id,
                    now
                ],
            )?;

            tx.execute(
                "INSERT INTO outbox_events (id, shop_id, entity_type, entity_id, operation, payload_json, sync_status, retry_count, created_at)
                 VALUES (?1, ?2, 'ledger_entry', ?3, 'append', ?4, 'pending', 0, ?5)",
                params![
                    new_uuid_v7(),
                    input.shop_id,
                    entry_id,
                    json!({
                        "id": entry_id,
                        "shop_id": input.shop_id,
                        "customer_id": target_customer_id,
                        "entry_type": "devir",
                        "signed_amount_kurus": row.balance_kurus,
                        "note": entry_note,
                        "import_batch_id": batch_id,
                        "created_by": input.actor_user_id,
                        "device_id": input.device_id,
                        "created_at": now
                    })
                    .to_string(),
                    now
                ],
            )?;

            ledger_entries_created += 1;
        }
    }

    tx.commit()?;

    Ok(CommitImportResult {
        batch: ImportBatchRecord {
            id: batch_id,
            shop_id: input.shop_id,
            source_filename: input.source_filename,
            row_count: input.rows.len() as i64,
            rolled_back_at: None,
            created_by: input.actor_user_id,
            created_at: now,
        },
        created_customers,
        merged_customers,
        skipped_rows,
        ledger_entries_created,
    })
}

/// 1-click rollback of an entire import batch using immutable 'iptal' reversal entries.
pub fn rollback_import_batch(
    conn: &mut Connection,
    shop_id: &str,
    batch_id: &str,
    actor_user_id: &str,
    device_id: &str,
) -> AppResult<RollbackImportResult> {
    check_admin(conn, actor_user_id)?;

    let tx = conn.transaction()?;

    let rolled_back: Option<Option<String>> = tx
        .query_row(
            "SELECT rolled_back_at FROM import_batches WHERE id = ?1 AND shop_id = ?2",
            params![batch_id, shop_id],
            |r| r.get(0),
        )
        .optional()?;

    match rolled_back {
        None => return Err(AppError::NotFound("Aktarim paketi bulunamadi".to_string())),
        Some(Some(_)) => {
            return Err(AppError::Conflict(
                "Bu aktarim paketi zaten geri alinmis".to_string(),
            ))
        }
        Some(None) => {}
    }

    let entries: Vec<(String, String, i64)> = {
        let mut stmt = tx.prepare(
            "SELECT le.id, le.customer_id, le.signed_amount_kurus
             FROM ledger_entries le
             WHERE le.shop_id = ?1
               AND le.import_batch_id = ?2
               AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)",
        )?;
        let rows = stmt
            .query_map(params![shop_id, batch_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };

    let now = now_iso8601();
    let mut reversed_entries = 0usize;

    for (orig_id, customer_id, orig_amount) in entries {
        let rev_id = new_uuid_v7();
        let rev_amount = -orig_amount;
        let note = "IPTAL: Toplu İçe Aktarım Geri Alındı";

        tx.execute(
            "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
             VALUES (?1, ?2, ?3, 'iptal', ?4, NULL, ?5, ?6, NULL, ?7, ?8, ?9)",
            params![rev_id, shop_id, customer_id, rev_amount, note, orig_id, actor_user_id, device_id, now],
        )?;

        tx.execute(
            "INSERT INTO outbox_events (id, shop_id, entity_type, entity_id, operation, payload_json, sync_status, retry_count, created_at)
             VALUES (?1, ?2, 'ledger_entry', ?3, 'append', ?4, 'pending', 0, ?5)",
            params![
                new_uuid_v7(),
                shop_id,
                rev_id,
                json!({
                    "id": rev_id,
                    "shop_id": shop_id,
                    "customer_id": customer_id,
                    "entry_type": "iptal",
                    "signed_amount_kurus": rev_amount,
                    "note": note,
                    "reverses_entry_id": orig_id,
                    "created_by": actor_user_id,
                    "device_id": device_id,
                    "created_at": now
                })
                .to_string(),
                now
            ],
        )?;

        reversed_entries += 1;
    }

    tx.execute(
        "UPDATE import_batches SET rolled_back_at = ?1 WHERE id = ?2",
        params![now, batch_id],
    )?;

    tx.commit()?;
    Ok(RollbackImportResult {
        batch_id: batch_id.to_string(),
        reversed_entries,
    })
}

pub fn list_import_batches(conn: &Connection, shop_id: &str) -> AppResult<Vec<ImportBatchRecord>> {
    let mut stmt = conn.prepare(
        "SELECT id, shop_id, source_filename, row_count, rolled_back_at, created_by, created_at
         FROM import_batches
         WHERE shop_id = ?1
         ORDER BY created_at DESC
         LIMIT 30",
    )?;
    let rows = stmt
        .query_map(params![shop_id], |r| {
            Ok(ImportBatchRecord {
                id: r.get(0)?,
                shop_id: r.get(1)?,
                source_filename: r.get(2)?,
                row_count: r.get(3)?,
                rolled_back_at: r.get(4)?,
                created_by: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// 1-click full data export (zero vendor lock-in). Admin-only.
pub fn export_full_shop_json(
    conn: &Connection,
    shop_id: &str,
    actor_user_id: &str,
) -> AppResult<String> {
    check_admin(conn, actor_user_id)?;

    let customers: Vec<Value> = {
        let mut stmt = conn.prepare(
            "SELECT customer_id, full_name, nickname, phone, credit_limit_kurus, due_days, status, balance_kurus, last_tx_at
             FROM v_customer_balances WHERE shop_id = ?1 ORDER BY full_name ASC",
        )?;
        let rows = stmt.query_map(params![shop_id], |r| {
            Ok(json!({
                "customer_id": r.get::<_, String>(0)?,
                "full_name": r.get::<_, String>(1)?,
                "nickname": r.get::<_, String>(2)?,
                "phone": r.get::<_, String>(3)?,
                "credit_limit_kurus": r.get::<_, i64>(4)?,
                "due_days": r.get::<_, i64>(5)?,
                "status": r.get::<_, String>(6)?,
                "balance_kurus": r.get::<_, i64>(7)?,
                "last_tx_at": r.get::<_, Option<String>>(8)?
            }))
        })?
        .collect::<Result<Vec<_>, _>>()?;
        rows
    };

    let ledger: Vec<Value> = {
        let mut stmt = conn.prepare(
            "SELECT id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at
             FROM ledger_entries WHERE shop_id = ?1 ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map(params![shop_id], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "customer_id": r.get::<_, String>(1)?,
                "entry_type": r.get::<_, String>(2)?,
                "signed_amount_kurus": r.get::<_, i64>(3)?,
                "payment_method": r.get::<_, Option<String>>(4)?,
                "note": r.get::<_, String>(5)?,
                "reverses_entry_id": r.get::<_, Option<String>>(6)?,
                "import_batch_id": r.get::<_, Option<String>>(7)?,
                "created_by": r.get::<_, String>(8)?,
                "device_id": r.get::<_, String>(9)?,
                "created_at": r.get::<_, String>(10)?
            }))
        })?
        .collect::<Result<Vec<_>, _>>()?;
        rows
    };

    let bundle = json!({
        "exported_at": now_iso8601(),
        "shop_id": shop_id,
        "format_version": 1,
        "customers": customers,
        "ledger_entries": ledger
    });

    Ok(serde_json::to_string_pretty(&bundle)?)
}
