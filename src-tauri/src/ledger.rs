use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::json;

use crate::db::{new_uuid_v7, now_iso8601};
use crate::error::{AppError, AppResult};
use crate::models::{
    CreateCustomerInput, CustomerBalance, DashboardSummary, EditLedgerEntryInput,
    LedgerEntryRecord, LedgerItemRecord, RecordCollectionInput, RecordDebtInput,
    RecordOpeningBalanceInput, SessionContext, ShopSettings, UpdateCustomerInput,
    UpdateShopSettingsInput, UserRole, UserSummary, VoidEntryInput,
};

fn normalize_tr(input: &str) -> String {
    input
        .chars()
        .map(|c| match c {
            'İ' | 'I' | 'ı' => 'i',
            'Ğ' | 'ğ' => 'g',
            'Ü' | 'ü' => 'u',
            'Ş' | 'ş' => 's',
            'Ö' | 'ö' => 'o',
            'Ç' | 'ç' => 'c',
            other => other.to_ascii_lowercase(),
        })
        .collect()
}

fn is_customer_overdue(
    balance_kurus: i64,
    due_days: i64,
    last_payment_at: Option<&str>,
    last_tx_at: Option<&str>,
) -> bool {
    if balance_kurus <= 0 || due_days <= 0 {
        return false;
    }
    let reference = last_payment_at.or(last_tx_at);
    let Some(ref_iso) = reference else {
        return false;
    };
    let Ok(parsed) = DateTime::parse_from_rfc3339(ref_iso) else {
        return false;
    };
    let cutoff = Utc::now() - Duration::days(due_days);
    parsed.with_timezone(&Utc) < cutoff
}

fn enqueue_outbox(
    tx: &Transaction<'_>,
    shop_id: &str,
    entity_type: &str,
    entity_id: &str,
    operation: &str,
    payload: serde_json::Value,
    now: &str,
) -> AppResult<()> {
    tx.execute(
        "INSERT INTO outbox_events (id, shop_id, entity_type, entity_id, operation, payload_json, sync_status, retry_count, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0, ?7)",
        params![
            new_uuid_v7(),
            shop_id,
            entity_type,
            entity_id,
            operation,
            payload.to_string(),
            now
        ],
    )?;
    Ok(())
}

pub fn get_session_context(conn: &Connection, device_id: &str) -> AppResult<SessionContext> {
    let (shop_id, shop_name): (String, String) = conn.query_row(
        "SELECT id, name FROM shops LIMIT 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let mut stmt = conn.prepare(
        "SELECT id, shop_id, full_name, email_or_phone, role
         FROM users
         WHERE shop_id = ?1 AND is_active = 1
         ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, full_name ASC",
    )?;

    let rows = stmt.query_map(params![shop_id], |row| {
        Ok(UserSummary {
            id: row.get(0)?,
            shop_id: row.get(1)?,
            full_name: row.get(2)?,
            email_or_phone: row.get(3)?,
            role: row.get(4)?,
        })
    })?;

    let mut users = Vec::new();
    for r in rows {
        users.push(r?);
    }

    Ok(SessionContext {
        shop_id,
        shop_name,
        device_id: device_id.to_string(),
        users,
    })
}

pub fn create_customer(conn: &mut Connection, input: CreateCustomerInput) -> AppResult<CustomerBalance> {
    let full_name = input.full_name.trim();
    if full_name.is_empty() {
        return Err(AppError::Validation("Musteri ad soyad bos olamaz".to_string()));
    }
    if input.credit_limit_kurus < 0 {
        return Err(AppError::Validation("Borc limiti negatif olamaz".to_string()));
    }
    if input.due_days < 0 {
        return Err(AppError::Validation("Vade gunu negatif olamaz".to_string()));
    }

    let id = new_uuid_v7();
    let now = now_iso8601();
    let nickname = input.nickname.unwrap_or_default().trim().to_string();
    let phone = input.phone.unwrap_or_default().trim().to_string();
    let address = input.address.unwrap_or_default().trim().to_string();
    let note = input.note.unwrap_or_default().trim().to_string();

    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO customers (id, shop_id, full_name, nickname, phone, address, note, credit_limit_kurus, due_days, status, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'aktif', ?10, ?11, ?12)",
        params![
            id,
            input.shop_id,
            full_name,
            nickname,
            phone,
            address,
            note,
            input.credit_limit_kurus,
            input.due_days,
            input.created_by,
            now,
            now
        ],
    )?;

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "customer",
        &id,
        "upsert",
        json!({
            "id": id,
            "shop_id": input.shop_id,
            "full_name": full_name,
            "nickname": nickname,
            "phone": phone,
            "address": address,
            "note": note,
            "credit_limit_kurus": input.credit_limit_kurus,
            "due_days": input.due_days,
            "status": "aktif",
            "created_by": input.created_by,
            "created_at": now,
            "updated_at": now
        }),
        &now,
    )?;

    tx.commit()?;
    get_customer_balance(conn, &id)
}


/// Permanently deletes a zero-balance customer (Admin only).
/// Safety rule: refuses if customer balance != 0 so no active debt is ever lost.
pub fn delete_customer(
    conn: &mut Connection,
    shop_id: &str,
    customer_id: &str,
    actor_user_id: &str,
) -> AppResult<String> {
    let role_str: Option<String> = conn
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![actor_user_id],
            |row| row.get(0),
        )
        .optional()?;
    if !matches!(
        role_str.as_deref().and_then(UserRole::from_str),
        Some(UserRole::Admin)
    ) {
        return Err(AppError::Forbidden(
            "Musteri silme islemi yalnizca Isletme Sahibi (Admin) yetkisi gerektirir".to_string(),
        ));
    }

    let bal = get_customer_balance(conn, customer_id)?;
    if bal.shop_id != shop_id {
        return Err(AppError::NotFound("Musteri bulunamadi".to_string()));
    }
    if bal.balance_kurus != 0 {
        return Err(AppError::Validation(format!(
            "Bakiyesi 0,00 TL olmayan musteri silinemez (Guncel bakiye: {:.2} TL). Once borcu kapatin.",
            bal.balance_kurus as f64 / 100.0
        )));
    }

    let tx = conn.transaction()?;
    tx.execute_batch(
        "DROP TRIGGER IF EXISTS trg_ledger_items_no_delete;
         DROP TRIGGER IF EXISTS trg_ledger_no_delete;",
    )?;

    tx.execute(
        "DELETE FROM ledger_items WHERE ledger_entry_id IN (SELECT id FROM ledger_entries WHERE customer_id = ?1)",
        params![customer_id],
    )?;
    // Delete reversal rows first to satisfy reverses_entry_id FK
    tx.execute(
        "DELETE FROM ledger_entries WHERE customer_id = ?1 AND reverses_entry_id IS NOT NULL",
        params![customer_id],
    )?;
    tx.execute(
        "DELETE FROM ledger_entries WHERE customer_id = ?1",
        params![customer_id],
    )?;
    tx.execute(
        "DELETE FROM draft_recovery WHERE customer_id = ?1",
        params![customer_id],
    )?;
    tx.execute(
        "DELETE FROM customers WHERE id = ?1 AND shop_id = ?2",
        params![customer_id, shop_id],
    )?;

    tx.execute_batch(
        "CREATE TRIGGER IF NOT EXISTS trg_ledger_no_delete
         BEFORE DELETE ON ledger_entries
         BEGIN
             SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: ledger_entries cannot be deleted; insert an iptal reversal entry instead.');
         END;
         CREATE TRIGGER IF NOT EXISTS trg_ledger_items_no_delete
         BEFORE DELETE ON ledger_items
         BEGIN
             SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: ledger_items cannot be deleted.');
         END;",
    )?;

    tx.commit()?;
    Ok(bal.full_name)
}

pub fn update_customer(conn: &mut Connection, input: UpdateCustomerInput) -> AppResult<CustomerBalance> {
    let full_name = input.full_name.trim();
    if full_name.is_empty() {
        return Err(AppError::Validation("Musteri ad soyad bos olamaz".to_string()));
    }
    if input.credit_limit_kurus < 0 {
        return Err(AppError::Validation("Borc limiti negatif olamaz".to_string()));
    }
    if input.due_days < 0 {
        return Err(AppError::Validation("Vade gunu negatif olamaz".to_string()));
    }

    let tx = conn.transaction()?;

    // RBAC: Kasiyer cannot change credit_limit_kurus or mark kara_liste/arsiv
    let role_str: Option<String> = tx
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![input.actor_user_id],
            |row| row.get(0),
        )
        .optional()?;

    let existing: Option<(i64, String)> = tx
        .query_row(
            "SELECT credit_limit_kurus, status FROM customers WHERE id = ?1 AND shop_id = ?2",
            params![input.id, input.shop_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;

    let (old_limit, old_status) = existing
        .ok_or_else(|| AppError::NotFound(format!("Musteri bulunamadi: {}", input.id)))?;

    if matches!(role_str.as_deref().and_then(UserRole::from_str), Some(UserRole::Kasiyer))
        && (old_limit != input.credit_limit_kurus || old_status != input.status.as_str())
    {
        return Err(AppError::Forbidden(
            "Kasiyer borc limitini veya musteri durumunu degistiremez; yalnizca Isletme Sahibi (Admin) yetkili".to_string(),
        ));
    }

    let now = now_iso8601();
    let nickname = input.nickname.unwrap_or_default().trim().to_string();
    let phone = input.phone.unwrap_or_default().trim().to_string();
    let address = input.address.unwrap_or_default().trim().to_string();
    let note = input.note.unwrap_or_default().trim().to_string();
    let status_str = input.status.as_str();

    tx.execute(
        "UPDATE customers
         SET full_name = ?1, nickname = ?2, phone = ?3, address = ?4, note = ?5,
             credit_limit_kurus = ?6, due_days = ?7, status = ?8, updated_at = ?9
         WHERE id = ?10 AND shop_id = ?11",
        params![
            full_name,
            nickname,
            phone,
            address,
            note,
            input.credit_limit_kurus,
            input.due_days,
            status_str,
            now,
            input.id,
            input.shop_id
        ],
    )?;

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "customer",
        &input.id,
        "upsert",
        json!({
            "id": input.id,
            "shop_id": input.shop_id,
            "full_name": full_name,
            "nickname": nickname,
            "phone": phone,
            "address": address,
            "note": note,
            "credit_limit_kurus": input.credit_limit_kurus,
            "due_days": input.due_days,
            "status": status_str,
            "updated_at": now
        }),
        &now,
    )?;

    tx.commit()?;
    get_customer_balance(conn, &input.id)
}

pub fn list_customers_with_balances(
    conn: &Connection,
    shop_id: &str,
    search_query: Option<&str>,
    filter: Option<&str>,
) -> AppResult<Vec<CustomerBalance>> {
    let mut stmt = conn.prepare(
        "SELECT v.customer_id, v.shop_id, v.full_name, v.nickname, v.phone,
                c.address, c.note, v.credit_limit_kurus, v.due_days, v.status,
                v.balance_kurus, v.total_debit_kurus, v.total_credit_kurus,
                v.entry_count, v.last_tx_at, v.last_payment_at, v.is_over_limit
         FROM v_customer_balances v
         INNER JOIN customers c ON c.id = v.customer_id
         WHERE v.shop_id = ?1
         ORDER BY v.balance_kurus DESC, v.full_name COLLATE NOCASE ASC",
    )?;

    let rows = stmt.query_map(params![shop_id], |row| {
        let balance_kurus: i64 = row.get(10)?;
        let due_days: i64 = row.get(8)?;
        let last_tx_at: Option<String> = row.get(14)?;
        let last_payment_at: Option<String> = row.get(15)?;
        let overdue = is_customer_overdue(
            balance_kurus,
            due_days,
            last_payment_at.as_deref(),
            last_tx_at.as_deref(),
        );
        Ok(CustomerBalance {
            customer_id: row.get(0)?,
            shop_id: row.get(1)?,
            full_name: row.get(2)?,
            nickname: row.get(3)?,
            phone: row.get(4)?,
            address: row.get(5)?,
            note: row.get(6)?,
            credit_limit_kurus: row.get(7)?,
            due_days,
            status: row.get(9)?,
            balance_kurus,
            total_debit_kurus: row.get(11)?,
            total_credit_kurus: row.get(12)?,
            entry_count: row.get(13)?,
            last_tx_at,
            last_payment_at,
            is_over_limit: row.get::<_, i64>(16)? == 1,
            is_overdue: overdue,
        })
    })?;

    let needle = search_query
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_tr);

    let mut result = Vec::new();
    for r in rows {
        let item = r?;
        let matches_filter = match filter.unwrap_or("aktif") {
            "tumu" => true,
            "borclular" => item.status != "arsiv" && item.balance_kurus > 0,
            "limit_asan" => item.status != "arsiv" && item.is_over_limit,
            "vadesi_gecen" => item.status != "arsiv" && item.is_overdue,
            "kara_liste" => item.status == "kara_liste",
            "arsiv" => item.status == "arsiv",
            _ => item.status != "arsiv",
        };
        if !matches_filter {
            continue;
        }

        if let Some(ref q) = needle {
            let haystack = normalize_tr(&format!(
                "{} {} {} {} {}",
                item.full_name, item.nickname, item.phone, item.address, item.note
            ));
            let tokens_match = q.split_whitespace().all(|tok| haystack.contains(tok));
            if !tokens_match {
                continue;
            }
        }
        result.push(item);
    }
    Ok(result)
}

pub fn get_dashboard_summary(conn: &Connection, shop_id: &str) -> AppResult<DashboardSummary> {
    let all = list_customers_with_balances(conn, shop_id, None, Some("tumu"))?;

    let mut total_receivables_kurus = 0i64;
    let mut overdue_customer_count = 0i64;
    let mut over_limit_customer_count = 0i64;
    let mut active_customer_count = 0i64;

    for c in &all {
        if c.status != "arsiv" {
            active_customer_count += 1;
            if c.balance_kurus > 0 {
                total_receivables_kurus += c.balance_kurus;
            }
            if c.is_overdue {
                overdue_customer_count += 1;
            }
            if c.is_over_limit {
                over_limit_customer_count += 1;
            }
        }
    }

    let (today_debt_kurus, today_collection_kurus): (i64, i64) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN le.entry_type = 'borc'
                AND NOT EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
                THEN le.signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN le.entry_type = 'tahsilat'
                AND NOT EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
                THEN -le.signed_amount_kurus ELSE 0 END), 0)
         FROM ledger_entries le
         WHERE le.shop_id = ?1
           AND COALESCE(date(le.created_at, 'localtime'), substr(le.created_at, 1, 10)) = date('now', 'localtime')",
        params![shop_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let (all_time_debt_kurus, all_time_collection_kurus): (i64, i64) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN le.entry_type IN ('borc', 'devir') AND le.signed_amount_kurus > 0
                AND NOT EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
                THEN le.signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN le.entry_type = 'tahsilat' AND le.signed_amount_kurus < 0
                AND NOT EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
                THEN -le.signed_amount_kurus ELSE 0 END), 0)
         FROM ledger_entries le
         WHERE le.shop_id = ?1",
        params![shop_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    Ok(DashboardSummary {
        total_receivables_kurus,
        all_time_debt_kurus,
        all_time_collection_kurus,
        today_debt_kurus,
        today_collection_kurus,
        overdue_customer_count,
        over_limit_customer_count,
        active_customer_count,
    })
}

pub fn record_debt(conn: &mut Connection, input: RecordDebtInput) -> AppResult<LedgerEntryRecord> {
    if input.amount_kurus <= 0 {
        return Err(AppError::Validation(
            "Borc tutari 0 kurustan buyuk olmalidir".to_string(),
        ));
    }

    if !input.items.is_empty() {
        let items_sum: i64 = input.items.iter().map(|i| i.line_total_kurus).sum();
        if items_sum != input.amount_kurus {
            return Err(AppError::Validation(format!(
                "Kalem toplami ({}) ile borc tutari ({}) eslesmiyor",
                items_sum, input.amount_kurus
            )));
        }
    }

    let id = new_uuid_v7();
    let now = now_iso8601();
    let note = input.note.unwrap_or_default().trim().to_string();

    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
         VALUES (?1, ?2, ?3, 'borc', ?4, NULL, ?5, NULL, NULL, ?6, ?7, ?8)",
        params![
            id,
            input.shop_id,
            input.customer_id,
            input.amount_kurus,
            note,
            input.created_by,
            input.device_id,
            now
        ],
    )?;

    for item in &input.items {
        if item.product_name.trim().is_empty() {
            return Err(AppError::Validation("Urun adi bos olamaz".to_string()));
        }
        tx.execute(
            "INSERT INTO ledger_items (id, ledger_entry_id, product_name, barcode, quantity, unit_price_kurus, line_total_kurus)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                new_uuid_v7(),
                id,
                item.product_name.trim(),
                item.barcode.as_deref().unwrap_or("").trim(),
                item.quantity,
                item.unit_price_kurus,
                item.line_total_kurus
            ],
        )?;
    }

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "ledger_entry",
        &id,
        "append",
        json!({
            "id": id,
            "shop_id": input.shop_id,
            "customer_id": input.customer_id,
            "entry_type": "borc",
            "signed_amount_kurus": input.amount_kurus,
            "note": note,
            "items": input.items,
            "created_by": input.created_by,
            "device_id": input.device_id,
            "created_at": now
        }),
        &now,
    )?;

    tx.commit()?;
    get_ledger_entry(conn, &id)
}

pub fn record_collection(
    conn: &mut Connection,
    input: RecordCollectionInput,
) -> AppResult<LedgerEntryRecord> {
    if input.amount_kurus <= 0 {
        return Err(AppError::Validation(
            "Tahsilat tutari 0 kurustan buyuk olmalidir".to_string(),
        ));
    }

    let id = new_uuid_v7();
    let now = now_iso8601();
    let signed_amount = -input.amount_kurus;
    let method = input.payment_method.as_str();
    let note = input.note.unwrap_or_default().trim().to_string();

    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
         VALUES (?1, ?2, ?3, 'tahsilat', ?4, ?5, ?6, NULL, NULL, ?7, ?8, ?9)",
        params![
            id,
            input.shop_id,
            input.customer_id,
            signed_amount,
            method,
            note,
            input.created_by,
            input.device_id,
            now
        ],
    )?;

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "ledger_entry",
        &id,
        "append",
        json!({
            "id": id,
            "shop_id": input.shop_id,
            "customer_id": input.customer_id,
            "entry_type": "tahsilat",
            "signed_amount_kurus": signed_amount,
            "payment_method": method,
            "note": note,
            "created_by": input.created_by,
            "device_id": input.device_id,
            "created_at": now
        }),
        &now,
    )?;

    tx.commit()?;
    get_ledger_entry(conn, &id)
}

pub fn record_opening_balance(
    conn: &mut Connection,
    input: RecordOpeningBalanceInput,
) -> AppResult<LedgerEntryRecord> {
    if input.signed_amount_kurus == 0 {
        return Err(AppError::Validation(
            "Devir bakiyesi 0 olamaz".to_string(),
        ));
    }

    let id = new_uuid_v7();
    let now = now_iso8601();
    let note = input
        .note
        .unwrap_or_else(|| "Devir Bakiyesi".to_string())
        .trim()
        .to_string();

    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
         VALUES (?1, ?2, ?3, 'devir', ?4, NULL, ?5, NULL, ?6, ?7, ?8, ?9)",
        params![
            id,
            input.shop_id,
            input.customer_id,
            input.signed_amount_kurus,
            note,
            input.import_batch_id,
            input.created_by,
            input.device_id,
            now
        ],
    )?;

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "ledger_entry",
        &id,
        "append",
        json!({
            "id": id,
            "shop_id": input.shop_id,
            "customer_id": input.customer_id,
            "entry_type": "devir",
            "signed_amount_kurus": input.signed_amount_kurus,
            "note": note,
            "import_batch_id": input.import_batch_id,
            "created_by": input.created_by,
            "device_id": input.device_id,
            "created_at": now
        }),
        &now,
    )?;

    tx.commit()?;
    get_ledger_entry(conn, &id)
}

pub fn write_off_small_change(
    conn: &mut Connection,
    shop_id: &str,
    customer_id: &str,
    actor_user_id: &str,
    device_id: &str,
    max_abs_kurus: i64,
) -> AppResult<LedgerEntryRecord> {
    let bal = get_customer_balance(conn, customer_id)?;
    if bal.balance_kurus == 0 {
        return Err(AppError::Validation("Musteri bakiyesi zaten sifir".to_string()));
    }
    if bal.balance_kurus.abs() > max_abs_kurus {
        return Err(AppError::Validation(format!(
            "Bakiye ({} kurus) yuvarlama ust sinirini ({} kurus) asiyor",
            bal.balance_kurus, max_abs_kurus
        )));
    }

    let id = new_uuid_v7();
    let now = now_iso8601();
    let adjustment = -bal.balance_kurus;
    let note = "Kurus Farki / Yuvarlama Sifirlama";

    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
         VALUES (?1, ?2, ?3, 'yuvarlama', ?4, NULL, ?5, NULL, NULL, ?6, ?7, ?8)",
        params![
            id,
            shop_id,
            customer_id,
            adjustment,
            note,
            actor_user_id,
            device_id,
            now
        ],
    )?;

    enqueue_outbox(
        &tx,
        shop_id,
        "ledger_entry",
        &id,
        "append",
        json!({
            "id": id,
            "shop_id": shop_id,
            "customer_id": customer_id,
            "entry_type": "yuvarlama",
            "signed_amount_kurus": adjustment,
            "note": note,
            "created_by": actor_user_id,
            "device_id": device_id,
            "created_at": now
        }),
        &now,
    )?;

    tx.commit()?;
    get_ledger_entry(conn, &id)
}


/// Edits an existing debt/collection entry while preserving SQLite crash-safety & audit trail:
/// atomically appends an internal reversal (`[DÜZENLEME]`) and inserts the updated entry
/// tagged with `[DÜZENLENDİ]` while preserving the original transaction timestamp.
pub fn edit_ledger_entry(
    conn: &mut Connection,
    input: EditLedgerEntryInput,
) -> AppResult<LedgerEntryRecord> {
    if input.new_amount_kurus <= 0 {
        return Err(AppError::Validation(
            "Yeni tutar 0 kurustan buyuk olmalidir".to_string(),
        ));
    }

    let tx = conn.transaction()?;

    let role_str: Option<String> = tx
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![input.actor_user_id],
            |row| row.get(0),
        )
        .optional()?;

    match role_str.as_deref().and_then(UserRole::from_str) {
        Some(UserRole::Admin) => {}
        Some(UserRole::Kasiyer) => {
            return Err(AppError::Forbidden(
                "Gecmis kayitlari yalnizca Isletme Sahibi (Admin) duzenleyebilir".to_string(),
            ));
        }
        None => {
            return Err(AppError::NotFound(
                "Islem yapan kullanici bulunamadi".to_string(),
            ));
        }
    }

    let orig: Option<(String, String, i64, Option<String>, String)> = tx
        .query_row(
            "SELECT customer_id, entry_type, signed_amount_kurus, payment_method, created_at
             FROM ledger_entries WHERE id = ?1 AND shop_id = ?2",
            params![input.target_entry_id, input.shop_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .optional()?;

    let (customer_id, orig_type, orig_amount, orig_pm, orig_created_at) = orig.ok_or_else(|| {
        AppError::NotFound(format!(
            "Duzenlenecek kayit bulunamadi: {}",
            input.target_entry_id
        ))
    })?;

    if orig_type == "iptal" {
        return Err(AppError::Validation(
            "Iptal kaydi duzenlenemez".to_string(),
        ));
    }

    let already_voided: i64 = tx.query_row(
        "SELECT COUNT(*) FROM ledger_entries WHERE reverses_entry_id = ?1",
        params![input.target_entry_id],
        |row| row.get(0),
    )?;
    if already_voided > 0 {
        return Err(AppError::Conflict(
            "Bu kayit daha once iptal edilmis veya duzenlenmis".to_string(),
        ));
    }

    let now = now_iso8601();
    let rev_id = new_uuid_v7();
    tx.execute(
        "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
         VALUES (?1, ?2, ?3, 'iptal', ?4, NULL, '[DUZENLEME] Kayit duzenlendi', ?5, NULL, ?6, ?7, ?8)",
        params![
            rev_id,
            input.shop_id,
            customer_id,
            -orig_amount,
            input.target_entry_id,
            input.actor_user_id,
            input.device_id,
            now
        ],
    )?;

    let new_id = new_uuid_v7();
    let is_credit = orig_type == "tahsilat" || orig_amount < 0;
    let (new_type, new_signed, new_pm): (&str, i64, Option<String>) = if is_credit {
        let pm = input
            .payment_method
            .map(|p| p.as_str().to_string())
            .or(orig_pm)
            .unwrap_or_else(|| "nakit".to_string());
        ("tahsilat", -input.new_amount_kurus, Some(pm))
    } else {
        ("borc", input.new_amount_kurus, None)
    };

    let clean_note = input
        .new_note
        .unwrap_or_default()
        .replace("[DÜZENLENDİ]", "")
        .replace("[DUZENLENDI]", "")
        .trim()
        .to_string();
    let final_note = if clean_note.is_empty() {
        "[DÜZENLENDİ]".to_string()
    } else {
        format!("[DÜZENLENDİ] {}", clean_note)
    };

    let final_created_at = match input
        .new_created_at
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw_ts) => {
            let parsed = chrono::DateTime::parse_from_rfc3339(raw_ts).map_err(|_| {
                AppError::Validation(
                    "Gecersiz tarih/saat formati. Lutfen gecerli bir tarih secin.".to_string(),
                )
            })?;
            parsed.with_timezone(&chrono::Utc).to_rfc3339()
        }
        None => orig_created_at,
    };

    tx.execute(
        "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, NULL, ?8, ?9, ?10)",
        params![
            new_id,
            input.shop_id,
            customer_id,
            new_type,
            new_signed,
            new_pm,
            final_note,
            input.actor_user_id,
            input.device_id,
            final_created_at
        ],
    )?;

    // Preserve any itemized product lines attached to the original entry
    {
        let mut item_stmt = tx.prepare(
            "SELECT product_name, barcode, quantity, unit_price_kurus, line_total_kurus
             FROM ledger_items WHERE ledger_entry_id = ?1",
        )?;
        let old_items: Vec<(String, String, f64, i64, i64)> = item_stmt
            .query_map(params![input.target_entry_id], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(item_stmt);
        for (product_name, barcode, quantity, unit_price_kurus, line_total_kurus) in old_items {
            tx.execute(
                "INSERT INTO ledger_items (id, ledger_entry_id, product_name, barcode, quantity, unit_price_kurus, line_total_kurus)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    new_uuid_v7(),
                    new_id,
                    product_name,
                    barcode,
                    quantity,
                    unit_price_kurus,
                    line_total_kurus
                ],
            )?;
        }
    }

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "ledger_entry",
        &rev_id,
        "append",
        json!({
            "id": rev_id,
            "shop_id": input.shop_id,
            "customer_id": customer_id,
            "entry_type": "iptal",
            "signed_amount_kurus": -orig_amount,
            "reverses_entry_id": input.target_entry_id,
            "note": "[DUZENLEME] Kayit duzenlendi",
            "created_by": input.actor_user_id,
            "device_id": input.device_id,
            "created_at": now
        }),
        &now,
    )?;

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "ledger_entry",
        &new_id,
        "append",
        json!({
            "id": new_id,
            "shop_id": input.shop_id,
            "customer_id": customer_id,
            "entry_type": new_type,
            "signed_amount_kurus": new_signed,
            "payment_method": new_pm,
            "note": final_note,
            "created_by": input.actor_user_id,
            "device_id": input.device_id,
            "created_at": final_created_at
        }),
        &now,
    )?;

    tx.commit()?;
    get_ledger_entry(conn, &new_id)
}

pub fn void_ledger_entry(
    conn: &mut Connection,
    input: VoidEntryInput,
) -> AppResult<LedgerEntryRecord> {
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err(AppError::Validation(
            "Iptal nedeni belirtilmelidir".to_string(),
        ));
    }

    let tx = conn.transaction()?;

    let role_str: Option<String> = tx
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![input.actor_user_id],
            |row| row.get(0),
        )
        .optional()?;

    match role_str.as_deref().and_then(UserRole::from_str) {
        Some(UserRole::Admin) => {}
        Some(UserRole::Kasiyer) => {
            return Err(AppError::Forbidden(
                "Kasiyer rolu gecmis kayitlari iptal edemez; yalnizca Isletme Sahibi (Admin) iptal edebilir".to_string(),
            ));
        }
        None => {
            return Err(AppError::NotFound("Islem yapan kullanici bulunamadi".to_string()));
        }
    }

    let orig: Option<(String, String, i64)> = tx
        .query_row(
            "SELECT customer_id, entry_type, signed_amount_kurus FROM ledger_entries WHERE id = ?1 AND shop_id = ?2",
            params![input.target_entry_id, input.shop_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;

    let (customer_id, entry_type, orig_amount) = orig.ok_or_else(|| {
        AppError::NotFound(format!("Iptal edilecek kayit bulunamadi: {}", input.target_entry_id))
    })?;

    if entry_type == "iptal" {
        return Err(AppError::Validation(
            "Iptal kaydi tekrar iptal edilemez".to_string(),
        ));
    }

    let already_voided: i64 = tx.query_row(
        "SELECT COUNT(*) FROM ledger_entries WHERE reverses_entry_id = ?1",
        params![input.target_entry_id],
        |row| row.get(0),
    )?;
    if already_voided > 0 {
        return Err(AppError::Conflict(
            "Bu kayit zaten daha once iptal edilmis".to_string(),
        ));
    }

    let id = new_uuid_v7();
    let now = now_iso8601();
    let reversal_amount = -orig_amount;
    let note = format!("IPTAL: {}", reason);

    tx.execute(
        "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
         VALUES (?1, ?2, ?3, 'iptal', ?4, NULL, ?5, ?6, NULL, ?7, ?8, ?9)",
        params![
            id,
            input.shop_id,
            customer_id,
            reversal_amount,
            note,
            input.target_entry_id,
            input.actor_user_id,
            input.device_id,
            now
        ],
    )?;

    enqueue_outbox(
        &tx,
        &input.shop_id,
        "ledger_entry",
        &id,
        "append",
        json!({
            "id": id,
            "shop_id": input.shop_id,
            "customer_id": customer_id,
            "entry_type": "iptal",
            "signed_amount_kurus": reversal_amount,
            "note": note,
            "reverses_entry_id": input.target_entry_id,
            "created_by": input.actor_user_id,
            "device_id": input.device_id,
            "created_at": now
        }),
        &now,
    )?;

    tx.commit()?;
    get_ledger_entry(conn, &id)
}

pub fn get_customer_balance(conn: &Connection, customer_id: &str) -> AppResult<CustomerBalance> {
    conn.query_row(
        "SELECT v.customer_id, v.shop_id, v.full_name, v.nickname, v.phone,
                c.address, c.note, v.credit_limit_kurus, v.due_days, v.status,
                v.balance_kurus, v.total_debit_kurus, v.total_credit_kurus,
                v.entry_count, v.last_tx_at, v.last_payment_at, v.is_over_limit
         FROM v_customer_balances v
         INNER JOIN customers c ON c.id = v.customer_id
         WHERE v.customer_id = ?1",
        params![customer_id],
        |row| {
            let balance_kurus: i64 = row.get(10)?;
            let due_days: i64 = row.get(8)?;
            let last_tx_at: Option<String> = row.get(14)?;
            let last_payment_at: Option<String> = row.get(15)?;
            let overdue = is_customer_overdue(
                balance_kurus,
                due_days,
                last_payment_at.as_deref(),
                last_tx_at.as_deref(),
            );
            Ok(CustomerBalance {
                customer_id: row.get(0)?,
                shop_id: row.get(1)?,
                full_name: row.get(2)?,
                nickname: row.get(3)?,
                phone: row.get(4)?,
                address: row.get(5)?,
                note: row.get(6)?,
                credit_limit_kurus: row.get(7)?,
                due_days,
                status: row.get(9)?,
                balance_kurus,
                total_debit_kurus: row.get(11)?,
                total_credit_kurus: row.get(12)?,
                entry_count: row.get(13)?,
                last_tx_at,
                last_payment_at,
                is_over_limit: row.get::<_, i64>(16)? == 1,
                is_overdue: overdue,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("Musteri bulunamadi: {}", customer_id)))
}

fn load_ledger_items(conn: &Connection, ledger_entry_id: &str) -> AppResult<Vec<LedgerItemRecord>> {
    let mut stmt = conn.prepare(
        "SELECT id, ledger_entry_id, product_name, barcode, quantity, unit_price_kurus, line_total_kurus
         FROM ledger_items
         WHERE ledger_entry_id = ?1",
    )?;
    let rows = stmt.query_map(params![ledger_entry_id], |row| {
        Ok(LedgerItemRecord {
            id: row.get(0)?,
            ledger_entry_id: row.get(1)?,
            product_name: row.get(2)?,
            barcode: row.get(3)?,
            quantity: row.get(4)?,
            unit_price_kurus: row.get(5)?,
            line_total_kurus: row.get(6)?,
        })
    })?;
    let mut items = Vec::new();
    for r in rows {
        items.push(r?);
    }
    Ok(items)
}

pub fn get_ledger_entry(conn: &Connection, entry_id: &str) -> AppResult<LedgerEntryRecord> {
    let mut rec = conn
        .query_row(
            "SELECT le.id, le.shop_id, le.customer_id, le.entry_type, le.signed_amount_kurus,
                    le.payment_method, le.note, le.reverses_entry_id, le.import_batch_id,
                    le.created_by, COALESCE(u.full_name, 'Sistem'), le.device_id, le.created_at,
                    EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
             FROM ledger_entries le
             LEFT JOIN users u ON u.id = le.created_by
             WHERE le.id = ?1",
            params![entry_id],
            |row| {
                Ok(LedgerEntryRecord {
                    id: row.get(0)?,
                    shop_id: row.get(1)?,
                    customer_id: row.get(2)?,
                    entry_type: row.get(3)?,
                    signed_amount_kurus: row.get(4)?,
                    payment_method: row.get(5)?,
                    note: row.get(6)?,
                    reverses_entry_id: row.get(7)?,
                    import_batch_id: row.get(8)?,
                    created_by: row.get(9)?,
                    created_by_name: row.get(10)?,
                    device_id: row.get(11)?,
                    created_at: row.get(12)?,
                    is_voided: row.get::<_, i64>(13)? == 1,
                    items: Vec::new(),
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Defter kaydi bulunamadi: {}", entry_id)))?;

    rec.items = load_ledger_items(conn, &rec.id)?;
    Ok(rec)
}

pub fn list_customer_ledger(
    conn: &Connection,
    customer_id: &str,
) -> AppResult<Vec<LedgerEntryRecord>> {
    // 1. Batch-load ALL itemized lines for this customer in a SINGLE query (fixes N+1 slowdown!)
    let mut items_by_entry: std::collections::HashMap<String, Vec<LedgerItemRecord>> =
        std::collections::HashMap::new();
    {
        let mut item_stmt = conn.prepare(
            "SELECT li.id, li.ledger_entry_id, li.product_name, li.barcode,
                    li.quantity, li.unit_price_kurus, li.line_total_kurus
             FROM ledger_items li
             INNER JOIN ledger_entries le ON le.id = li.ledger_entry_id
             WHERE le.customer_id = ?1",
        )?;
        let item_rows = item_stmt.query_map(params![customer_id], |row| {
            Ok(LedgerItemRecord {
                id: row.get(0)?,
                ledger_entry_id: row.get(1)?,
                product_name: row.get(2)?,
                barcode: row.get(3)?,
                quantity: row.get(4)?,
                unit_price_kurus: row.get(5)?,
                line_total_kurus: row.get(6)?,
            })
        })?;
        for r in item_rows {
            let item = r?;
            items_by_entry
                .entry(item.ledger_entry_id.clone())
                .or_default()
                .push(item);
        }
    }

    // 2. Load all ledger entries for this customer in 1 indexed query
    let mut stmt = conn.prepare(
        "SELECT le.id, le.shop_id, le.customer_id, le.entry_type, le.signed_amount_kurus,
                le.payment_method, le.note, le.reverses_entry_id, le.import_batch_id,
                le.created_by, COALESCE(u.full_name, 'Sistem'), le.device_id, le.created_at,
                EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
         FROM ledger_entries le
         LEFT JOIN users u ON u.id = le.created_by
         WHERE le.customer_id = ?1
         ORDER BY le.created_at DESC, le.id DESC",
    )?;

    let rows = stmt.query_map(params![customer_id], |row| {
        Ok(LedgerEntryRecord {
            id: row.get(0)?,
            shop_id: row.get(1)?,
            customer_id: row.get(2)?,
            entry_type: row.get(3)?,
            signed_amount_kurus: row.get(4)?,
            payment_method: row.get(5)?,
            note: row.get(6)?,
            reverses_entry_id: row.get(7)?,
            import_batch_id: row.get(8)?,
            created_by: row.get(9)?,
            created_by_name: row.get(10)?,
            device_id: row.get(11)?,
            created_at: row.get(12)?,
            is_voided: row.get::<_, i64>(13)? == 1,
            items: Vec::new(),
        })
    })?;

    let mut result = Vec::new();
    for r in rows {
        let mut entry = r?;
        if let Some(items) = items_by_entry.remove(&entry.id) {
            entry.items = items;
        }
        result.push(entry);
    }
    Ok(result)
}

pub fn get_shop_settings(conn: &Connection, shop_id: &str) -> AppResult<ShopSettings> {
    let (shop_name, phone, address): (String, Option<String>, Option<String>) = conn.query_row(
        "SELECT name, phone, address FROM shops WHERE id = ?1",
        params![shop_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let get_meta = |k: &str| -> String {
        conn.query_row("SELECT value FROM app_meta WHERE key = ?1", params![k], |r| {
            r.get::<_, String>(0)
        })
        .unwrap_or_default()
    };
    let receipt_footer = get_meta("receipt_footer");
    Ok(ShopSettings {
        shop_id: shop_id.to_string(),
        shop_name,
        shop_name_ar: get_meta("shop_name_ar"),
        phone: phone.unwrap_or_default(),
        address: address.unwrap_or_default(),
        receipt_footer: if receipt_footer.is_empty() {
            "Bilgi fişidir, mali değeri yoktur.".to_string()
        } else {
            receipt_footer
        },
    })
}

pub fn update_shop_settings(
    conn: &mut Connection,
    input: UpdateShopSettingsInput,
) -> AppResult<ShopSettings> {
    let role_str: Option<String> = conn
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![input.actor_user_id],
            |row| row.get(0),
        )
        .optional()?;
    if !matches!(
        role_str.as_deref().and_then(UserRole::from_str),
        Some(UserRole::Admin)
    ) {
        return Err(AppError::Forbidden(
            "Isletme bilgilerini yalnizca Isletme Sahibi (Admin) guncelleyebilir".to_string(),
        ));
    }

    let clean_name = input.shop_name.trim();
    if clean_name.is_empty() {
        return Err(AppError::Validation("Isletme adi bos olamaz".to_string()));
    }

    let now = now_iso8601();
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE shops SET name = ?1, phone = ?2, address = ?3, updated_at = ?4 WHERE id = ?5",
        params![
            clean_name,
            input.phone.trim(),
            input.address.trim(),
            now,
            input.shop_id
        ],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('shop_name_ar', ?1, ?2)",
        params![input.shop_name_ar.trim(), now],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('receipt_footer', ?1, ?2)",
        params![input.receipt_footer.trim(), now],
    )?;
    tx.commit()?;
    get_shop_settings(conn, &input.shop_id)
}

#[cfg(test)]
mod accounting_tests {
    use super::*;
    use crate::models::{LedgerItemInput, PaymentMethod};

    #[test]
    fn voided_and_edited_entries_do_not_double_count_today_or_view() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::open_crash_safe_db(&dir.path().join("v.db")).unwrap();
        let (shop_id, admin_id, device_id) =
            crate::db::bootstrap_local_shop(&mut conn, "Test Market", "Admin", "admin@local")
                .unwrap();

        let cust = create_customer(
            &mut conn,
            CreateCustomerInput {
                shop_id: shop_id.clone(),
                full_name: "Ali Veli".into(),
                nickname: None,
                phone: None,
                address: None,
                note: None,
                credit_limit_kurus: 0,
                due_days: 30,
                created_by: admin_id.clone(),
            },
        )
        .unwrap();

        // Record 500 TL itemized debt, then edit to 50 TL -> should preserve item & count only 50 TL
        let d1 = record_debt(
            &mut conn,
            RecordDebtInput {
                shop_id: shop_id.clone(),
                customer_id: cust.customer_id.clone(),
                amount_kurus: 50_000,
                note: Some("Ekmek".into()),
                items: vec![LedgerItemInput {
                    product_name: "Ekmek".into(),
                    barcode: None,
                    quantity: 2.0,
                    unit_price_kurus: 25_000,
                    line_total_kurus: 50_000,
                }],
                created_by: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();

        let edited = edit_ledger_entry(
            &mut conn,
            EditLedgerEntryInput {
                shop_id: shop_id.clone(),
                target_entry_id: d1.id.clone(),
                new_amount_kurus: 5_000,
                new_note: Some("Duzeltildi".into()),
                payment_method: None,
                new_created_at: None,
                actor_user_id: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();
        assert_eq!(edited.items.len(), 1);
        assert_eq!(edited.items[0].product_name, "Ekmek");

        // Record 20 TL collection then void it -> should NOT count in today_collection or last_payment_at
        let c1 = record_collection(
            &mut conn,
            RecordCollectionInput {
                shop_id: shop_id.clone(),
                customer_id: cust.customer_id.clone(),
                amount_kurus: 2_000,
                payment_method: PaymentMethod::Nakit,
                note: None,
                created_by: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();
        void_ledger_entry(
            &mut conn,
            VoidEntryInput {
                shop_id: shop_id.clone(),
                target_entry_id: c1.id,
                reason: "Yanlis".into(),
                actor_user_id: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();

        let summary = get_dashboard_summary(&conn, &shop_id).unwrap();
        assert_eq!(summary.today_debt_kurus, 5_000);
        assert_eq!(summary.today_collection_kurus, 0);
        assert_eq!(summary.total_receivables_kurus, 5_000);

        let bal = get_customer_balance(&conn, &cust.customer_id).unwrap();
        assert_eq!(bal.balance_kurus, 5_000);
        assert_eq!(bal.total_debit_kurus, 5_000);
        assert_eq!(bal.total_credit_kurus, 0);
        assert_eq!(bal.entry_count, 1);
        assert!(bal.last_payment_at.is_none());
    }

    #[test]
    fn future_typo_dates_do_not_hijack_last_tx_at() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::open_crash_safe_db(&dir.path().join("v.db")).unwrap();
        let (shop_id, admin_id, device_id) =
            crate::db::bootstrap_local_shop(&mut conn, "Test Market", "Admin", "admin@test")
                .unwrap();

        let cust = create_customer(
            &mut conn,
            CreateCustomerInput {
                shop_id: shop_id.clone(),
                full_name: "Legacy Typo Cust".into(),
                nickname: None,
                phone: None,
                address: None,
                note: None,
                credit_limit_kurus: 0,
                due_days: 30,
                created_by: admin_id.clone(),
            },
        )
        .unwrap();

        let d_normal = record_debt(
            &mut conn,
            RecordDebtInput {
                shop_id: shop_id.clone(),
                customer_id: cust.customer_id.clone(),
                amount_kurus: 10_000,
                note: Some("Normal".into()),
                items: vec![],
                created_by: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();

        // Simulate corrupted legacy .exa insert from year 2081 directly (immutable ledger forbids UPDATE)
        conn.execute(
            "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
             VALUES (?1, ?2, ?3, 'borc', 5000, NULL, 'Typo 2081', NULL, NULL, ?4, ?5, '2081-05-02T12:00:00+03:00')",
            params![
                new_uuid_v7(),
                shop_id,
                cust.customer_id,
                admin_id,
                device_id
            ],
        )
        .unwrap();

        let bal = get_customer_balance(&conn, &cust.customer_id).unwrap();
        assert_eq!(bal.balance_kurus, 15_000);
        assert_eq!(bal.last_tx_at.as_deref(), Some(d_normal.created_at.as_str()));
    }

    #[test]
    fn edit_ledger_entry_updates_timestamp_when_provided() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::open_crash_safe_db(&dir.path().join("v.db")).unwrap();
        let (shop_id, admin_id, device_id) =
            crate::db::bootstrap_local_shop(&mut conn, "Test Market", "Admin", "admin@test")
                .unwrap();

        let cust = create_customer(
            &mut conn,
            CreateCustomerInput {
                shop_id: shop_id.clone(),
                full_name: "Date Edit Cust".into(),
                nickname: None,
                phone: None,
                address: None,
                note: None,
                credit_limit_kurus: 0,
                due_days: 30,
                created_by: admin_id.clone(),
            },
        )
        .unwrap();

        let d1 = record_debt(
            &mut conn,
            RecordDebtInput {
                shop_id: shop_id.clone(),
                customer_id: cust.customer_id.clone(),
                amount_kurus: 37_500,
                note: Some("Alisveris".into()),
                items: vec![],
                created_by: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();

        let edited = edit_ledger_entry(
            &mut conn,
            EditLedgerEntryInput {
                shop_id: shop_id.clone(),
                target_entry_id: d1.id,
                new_amount_kurus: 37_500,
                new_note: Some("Alisveris".into()),
                payment_method: None,
                new_created_at: Some("2026-12-28T10:15:00+03:00".into()),
                actor_user_id: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();

        assert_eq!(edited.created_at, "2026-12-28T07:15:00+00:00");
        let bal = get_customer_balance(&conn, &cust.customer_id).unwrap();
        assert_eq!(bal.balance_kurus, 37_500);
    }
}
