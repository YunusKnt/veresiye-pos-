-- ============================================================================
-- VeresiyePro — Migration 003: Accurate Active-Only View & Report Archive
-- Zero table alterations — 100% backward-compatible with all existing data.
-- ============================================================================

DROP VIEW IF EXISTS v_customer_balances;

CREATE VIEW v_customer_balances AS
SELECT
    c.id                                                                            AS customer_id,
    c.shop_id                                                                       AS shop_id,
    c.full_name                                                                     AS full_name,
    c.nickname                                                                      AS nickname,
    c.phone                                                                         AS phone,
    c.credit_limit_kurus                                                            AS credit_limit_kurus,
    c.due_days                                                                      AS due_days,
    c.status                                                                        AS status,
    COALESCE(SUM(le.signed_amount_kurus), 0)                                        AS balance_kurus,
    COALESCE(SUM(CASE
        WHEN le.entry_type != 'iptal'
         AND le.signed_amount_kurus > 0
         AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
        THEN le.signed_amount_kurus ELSE 0 END), 0)                                  AS total_debit_kurus,
    COALESCE(SUM(CASE
        WHEN le.entry_type != 'iptal'
         AND le.signed_amount_kurus < 0
         AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
        THEN -le.signed_amount_kurus ELSE 0 END), 0)                                AS total_credit_kurus,
    COALESCE(SUM(CASE
        WHEN le.entry_type != 'iptal'
         AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
        THEN 1 ELSE 0 END), 0)                                                      AS entry_count,
    MAX(CASE
        WHEN le.entry_type != 'iptal'
         AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
        THEN le.created_at ELSE NULL END)                                           AS last_tx_at,
    MAX(CASE
        WHEN le.entry_type = 'tahsilat'
         AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
        THEN le.created_at ELSE NULL END)                                           AS last_payment_at,
    CASE
        WHEN c.credit_limit_kurus > 0 AND COALESCE(SUM(le.signed_amount_kurus), 0) > c.credit_limit_kurus
        THEN 1 ELSE 0
    END                                                                             AS is_over_limit
FROM customers c
LEFT JOIN ledger_entries le ON le.customer_id = c.id
GROUP BY c.id;

-- Generated PDF / Excel / Backup archive history (quick reopen & reveal in folder)
CREATE TABLE IF NOT EXISTS report_archive (
    id          TEXT PRIMARY KEY,
    report_type TEXT NOT NULL,
    title       TEXT NOT NULL,
    file_path   TEXT NOT NULL,
    created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_report_archive_created ON report_archive(created_at DESC);
