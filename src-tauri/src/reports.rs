use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::ledger;
use crate::models::CustomerBalance;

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
    pub top_debtors: Vec<CustomerBalance>,
    pub inactive_debtors: Vec<CustomerBalance>,
}

/// Generates date-range cash/collection summary, top debtors, and inactive debtors
/// (positive balance with no payment for >= inactive_days).
pub fn get_period_report(
    conn: &Connection,
    shop_id: &str,
    start_date: &str,
    end_date: &str,
    inactive_days: i64,
) -> AppResult<PeriodReport> {
    let start_bound = format!("{}T00:00:00", start_date.trim());
    let end_bound = format!("{}T23:59:59Z", end_date.trim());

    let (total_debt_kurus, total_collection_kurus, cash_kurus, card_kurus, transfer_kurus): (
        i64,
        i64,
        i64,
        i64,
        i64,
    ) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN entry_type = 'borc' THEN signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN entry_type = 'tahsilat' THEN -signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN entry_type = 'tahsilat' AND payment_method = 'nakit' THEN -signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN entry_type = 'tahsilat' AND payment_method = 'kart' THEN -signed_amount_kurus ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN entry_type = 'tahsilat' AND payment_method = 'havale' THEN -signed_amount_kurus ELSE 0 END), 0)
         FROM ledger_entries
         WHERE shop_id = ?1
           AND created_at >= ?2
           AND created_at <= ?3",
        params![shop_id, start_bound, end_bound],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;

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

    Ok(PeriodReport {
        start_date: start_date.to_string(),
        end_date: end_date.to_string(),
        total_debt_kurus,
        total_collection_kurus,
        cash_collection_kurus: cash_kurus,
        card_collection_kurus: card_kurus,
        transfer_collection_kurus: transfer_kurus,
        net_change_kurus: total_debt_kurus - total_collection_kurus,
        top_debtors,
        inactive_debtors,
    })
}
