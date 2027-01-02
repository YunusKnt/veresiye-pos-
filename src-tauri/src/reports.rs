use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;

use crate::db::{new_uuid_v7, now_iso8601};
use crate::error::AppResult;
use crate::ledger;
use crate::models::CustomerBalance;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonthlyTrendPoint {
    pub month_key: String, // YYYY-MM
    pub debt_kurus: i64,
    pub collection_kurus: i64,
    pub net_kurus: i64,
    pub tx_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeriodReport {
    pub start_date: String,
    pub end_date: String,
    pub total_debt_kurus: i64,
    pub total_collection_kurus: i64,
    pub cash_collection_kurus: i64,
    pub card_collection_kurus: i64,
    pub transfer_collection_kurus: i64,
    pub net_change_kurus: i64,
    pub entry_count: i64,
    pub collection_rate_pct: f64,
    pub monthly_trend: Vec<MonthlyTrendPoint>,
    pub top_debtors: Vec<CustomerBalance>,
    pub inactive_debtors: Vec<CustomerBalance>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportArchiveItem {
    pub id: String,
    pub report_type: String,
    pub title: String,
    pub file_path: String,
    pub created_at: String,
    pub exists_on_disk: bool,
}

/// Generates accurate date-range cash/collection summary (excluding voided/edited reversals
/// and respecting local calendar dates), monthly trend series, top debtors, and inactive debtors.
pub fn get_period_report(
    conn: &Connection,
    shop_id: &str,
    start_date: &str,
    end_date: &str,
    inactive_days: i64,
) -> AppResult<PeriodReport> {
    let start_day = start_date.trim();
    let end_day = end_date.trim();

    let (
        total_debt_kurus,
        total_collection_kurus,
        cash_kurus,
        card_kurus,
        transfer_kurus,
        entry_count,
    ): (i64, i64, i64, i64, i64, i64) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN le.entry_type = 'borc' THEN le.signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN le.entry_type = 'tahsilat' THEN -le.signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN le.entry_type = 'tahsilat' AND le.payment_method = 'nakit' THEN -le.signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN le.entry_type = 'tahsilat' AND le.payment_method = 'kart' THEN -le.signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN le.entry_type = 'tahsilat' AND le.payment_method = 'havale' THEN -le.signed_amount_kurus ELSE 0 END), 0),
            COUNT(*)
         FROM ledger_entries le
         WHERE le.shop_id = ?1
           AND le.entry_type != 'iptal'
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
           AND COALESCE(date(le.created_at, 'localtime'), substr(le.created_at, 1, 10)) >= ?2
           AND COALESCE(date(le.created_at, 'localtime'), substr(le.created_at, 1, 10)) <= ?3",
        params![shop_id, start_day, end_day],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
    )?;

    // Monthly trend within the selected range (for charts & period analytics)
    let mut trend_stmt = conn.prepare(
        "SELECT
            substr(COALESCE(date(le.created_at, 'localtime'), substr(le.created_at, 1, 10)), 1, 7) AS ym,
            COALESCE(SUM(CASE WHEN le.entry_type = 'borc' THEN le.signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN le.entry_type = 'tahsilat' THEN -le.signed_amount_kurus ELSE 0 END), 0),
            COUNT(*)
         FROM ledger_entries le
         WHERE le.shop_id = ?1
           AND le.entry_type != 'iptal'
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
           AND COALESCE(date(le.created_at, 'localtime'), substr(le.created_at, 1, 10)) >= ?2
           AND COALESCE(date(le.created_at, 'localtime'), substr(le.created_at, 1, 10)) <= ?3
         GROUP BY ym
         ORDER BY ym ASC",
    )?;
    let monthly_trend: Vec<MonthlyTrendPoint> = trend_stmt
        .query_map(params![shop_id, start_day, end_day], |r| {
            let month_key: String = r.get(0)?;
            let debt_kurus: i64 = r.get(1)?;
            let collection_kurus: i64 = r.get(2)?;
            let tx_count: i64 = r.get(3)?;
            Ok(MonthlyTrendPoint {
                month_key,
                debt_kurus,
                collection_kurus,
                net_kurus: debt_kurus - collection_kurus,
                tx_count,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let all_debtors = ledger::list_customers_with_balances(conn, shop_id, None, Some("borclular"))?;
    let top_debtors: Vec<CustomerBalance> = all_debtors.iter().take(20).cloned().collect();

    let cutoff = Utc::now() - Duration::days(inactive_days.max(1));
    let inactive_debtors: Vec<CustomerBalance> = all_debtors
        .into_iter()
        .filter(|c| {
            let ref_iso = c.last_payment_at.as_deref().or(c.last_tx_at.as_deref());
            match ref_iso.and_then(|s| DateTime::parse_from_rfc3339(s).ok()) {
                Some(dt) => dt.with_timezone(&Utc) < cutoff,
                None => false,
            }
        })
        .collect();

    let collection_rate_pct = if total_debt_kurus > 0 {
        ((total_collection_kurus as f64 / total_debt_kurus as f64) * 1000.0).round() / 10.0
    } else {
        0.0
    };

    Ok(PeriodReport {
        start_date: start_day.to_string(),
        end_date: end_day.to_string(),
        total_debt_kurus,
        total_collection_kurus,
        cash_collection_kurus: cash_kurus,
        card_collection_kurus: card_kurus,
        transfer_collection_kurus: transfer_kurus,
        net_change_kurus: total_debt_kurus - total_collection_kurus,
        entry_count,
        collection_rate_pct,
        monthly_trend,
        top_debtors,
        inactive_debtors,
    })
}

pub fn record_report_archive(
    conn: &Connection,
    report_type: &str,
    title: &str,
    file_path: &str,
) -> AppResult<ReportArchiveItem> {
    let id = new_uuid_v7();
    let now = now_iso8601();
    conn.execute(
        "INSERT INTO report_archive (id, report_type, title, file_path, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, report_type, title, file_path, now],
    )?;
    // Keep archive tidy (latest 200 entries)
    let _ = conn.execute(
        "DELETE FROM report_archive
         WHERE id NOT IN (SELECT id FROM report_archive ORDER BY created_at DESC LIMIT 200)",
        [],
    );
    Ok(ReportArchiveItem {
        id,
        report_type: report_type.to_string(),
        title: title.to_string(),
        file_path: file_path.to_string(),
        created_at: now,
        exists_on_disk: Path::new(file_path).exists(),
    })
}

pub fn list_report_archive(conn: &Connection, limit: i64) -> AppResult<Vec<ReportArchiveItem>> {
    let mut stmt = conn.prepare(
        "SELECT id, report_type, title, file_path, created_at
         FROM report_archive
         ORDER BY created_at DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit.clamp(1, 200)], |r| {
        let file_path: String = r.get(3)?;
        Ok(ReportArchiveItem {
            id: r.get(0)?,
            report_type: r.get(1)?,
            title: r.get(2)?,
            exists_on_disk: Path::new(&file_path).exists(),
            file_path,
            created_at: r.get(4)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn delete_report_archive_item(conn: &Connection, id: &str) -> AppResult<bool> {
    let affected = conn.execute("DELETE FROM report_archive WHERE id = ?1", params![id])?;
    Ok(affected > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        CreateCustomerInput, EditLedgerEntryInput, PaymentMethod, RecordCollectionInput,
        RecordDebtInput, VoidEntryInput,
    };

    #[test]
    fn period_report_excludes_voided_and_edited_entries() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::open_crash_safe_db(&dir.path().join("r.db")).unwrap();
        let (shop_id, admin_id, device_id) =
            crate::db::bootstrap_local_shop(&mut conn, "Test Market", "Admin", "admin@local")
                .unwrap();

        let cust = ledger::create_customer(
            &mut conn,
            CreateCustomerInput {
                shop_id: shop_id.clone(),
                full_name: "Test Musteri".into(),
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

        // Add 500 TL debt then edit to 120 TL
        let d = ledger::record_debt(
            &mut conn,
            RecordDebtInput {
                shop_id: shop_id.clone(),
                customer_id: cust.customer_id.clone(),
                amount_kurus: 50_000,
                note: None,
                items: vec![],
                created_by: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();
        ledger::edit_ledger_entry(
            &mut conn,
            EditLedgerEntryInput {
                shop_id: shop_id.clone(),
                target_entry_id: d.id,
                new_amount_kurus: 12_000,
                new_note: Some("Duzeltildi".into()),
                payment_method: None,
                new_created_at: None,
                actor_user_id: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();

        // Add 40 TL cash collection and 30 TL card collection, void the card one
        ledger::record_collection(
            &mut conn,
            RecordCollectionInput {
                shop_id: shop_id.clone(),
                customer_id: cust.customer_id.clone(),
                amount_kurus: 4_000,
                payment_method: PaymentMethod::Nakit,
                note: None,
                created_by: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();
        let c_void = ledger::record_collection(
            &mut conn,
            RecordCollectionInput {
                shop_id: shop_id.clone(),
                customer_id: cust.customer_id.clone(),
                amount_kurus: 3_000,
                payment_method: PaymentMethod::Kart,
                note: None,
                created_by: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();
        ledger::void_ledger_entry(
            &mut conn,
            VoidEntryInput {
                shop_id: shop_id.clone(),
                target_entry_id: c_void.id,
                reason: "Hata".into(),
                actor_user_id: admin_id.clone(),
                device_id: device_id.clone(),
            },
        )
        .unwrap();

        let report = get_period_report(&conn, &shop_id, "2020-01-01", "2099-12-31", 30).unwrap();
        assert_eq!(report.total_debt_kurus, 12_000);
        assert_eq!(report.total_collection_kurus, 4_000);
        assert_eq!(report.cash_collection_kurus, 4_000);
        assert_eq!(report.card_collection_kurus, 0);
        assert_eq!(report.entry_count, 2);
        assert!(!report.monthly_trend.is_empty());

        let item = record_report_archive(&conn, "period_pdf", "Test Rapor", "C:\\tmp\\x.pdf").unwrap();
        let items = list_report_archive(&conn, 10).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, item.id);
        assert!(delete_report_archive_item(&conn, &item.id).unwrap());
    }
}
