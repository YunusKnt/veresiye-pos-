use rusqlite::{params, Connection, OptionalExtension};

use crate::db::now_iso8601;
use crate::error::{AppError, AppResult};
use crate::models::{DraftRecord, UpsertDraftInput};

/// Persists an unsaved form draft immediately under WAL + synchronous=FULL.
/// Designed to be called on frontend keystroke debounce (<= 300ms).
pub fn upsert_draft(conn: &mut Connection, input: UpsertDraftInput) -> AppResult<DraftRecord> {
    let key = input.draft_key.trim();
    if key.is_empty() {
        return Err(AppError::Validation("draft_key bos olamaz".to_string()));
    }
    if !matches!(input.form_type.as_str(), "borc" | "tahsilat" | "musteri") {
        return Err(AppError::Validation(format!(
            "Gecersiz form_type: {}",
            input.form_type
        )));
    }
    // Validate JSON payload before persisting
    let _: serde_json::Value = serde_json::from_str(&input.payload_json)?;

    let now = now_iso8601();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO draft_recovery (draft_key, form_type, customer_id, payload_json, operator_id, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(draft_key) DO UPDATE SET
            form_type    = excluded.form_type,
            customer_id  = excluded.customer_id,
            payload_json = excluded.payload_json,
            operator_id  = excluded.operator_id,
            updated_at   = excluded.updated_at",
        params![
            key,
            input.form_type,
            input.customer_id,
            input.payload_json,
            input.operator_id,
            now
        ],
    )?;
    tx.commit()?;

    get_draft(conn, key)?.ok_or_else(|| AppError::NotFound("Taslak kaydedilemedi".to_string()))
}

pub fn get_draft(conn: &Connection, draft_key: &str) -> AppResult<Option<DraftRecord>> {
    let rec = conn
        .query_row(
            "SELECT draft_key, form_type, customer_id, payload_json, operator_id, updated_at
             FROM draft_recovery WHERE draft_key = ?1",
            params![draft_key],
            |row| {
                Ok(DraftRecord {
                    draft_key: row.get(0)?,
                    form_type: row.get(1)?,
                    customer_id: row.get(2)?,
                    payload_json: row.get(3)?,
                    operator_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            },
        )
        .optional()?;
    Ok(rec)
}

pub fn list_recoverable_drafts(conn: &Connection) -> AppResult<Vec<DraftRecord>> {
    let mut stmt = conn.prepare(
        "SELECT draft_key, form_type, customer_id, payload_json, operator_id, updated_at
         FROM draft_recovery
         ORDER BY updated_at DESC",
    )?;

    let rows = stmt.query_map([], |row| {
        Ok(DraftRecord {
            draft_key: row.get(0)?,
            form_type: row.get(1)?,
            customer_id: row.get(2)?,
            payload_json: row.get(3)?,
            operator_id: row.get(4)?,
            updated_at: row.get(5)?,
        })
    })?;

    let mut drafts = Vec::new();
    for r in rows {
        drafts.push(r?);
    }
    Ok(drafts)
}

pub fn discard_draft(conn: &mut Connection, draft_key: &str) -> AppResult<bool> {
    let tx = conn.transaction()?;
    let affected = tx.execute(
        "DELETE FROM draft_recovery WHERE draft_key = ?1",
        params![draft_key],
    )?;
    tx.commit()?;
    Ok(affected > 0)
}
