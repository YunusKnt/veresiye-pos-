-- ============================================================================
-- VeresiyePro — Migration 004: Ignore Corrupted Far-Future Legacy Dates in View
-- Protects "Son İşleme Göre" ordering when legacy .exa files contain typo years
-- such as 2081, without altering or deleting any immutable ledger_entries row.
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
    COALESCE(
        MAX(CASE
            WHEN le.entry_type != 'iptal'
             AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
             AND date(le.created_at) <= date('now', 'localtime', '+2 days')
            THEN le.created_at ELSE NULL END),
        MAX(CASE
            WHEN le.entry_type != 'iptal'
             AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
            THEN le.created_at ELSE NULL END)
    )                                                                               AS last_tx_at,
    COALESCE(
        MAX(CASE
            WHEN le.entry_type = 'tahsilat'
             AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
             AND date(le.created_at) <= date('now', 'localtime', '+2 days')
            THEN le.created_at ELSE NULL END),
        MAX(CASE
            WHEN le.entry_type = 'tahsilat'
             AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
            THEN le.created_at ELSE NULL END)
    )                                                                               AS last_payment_at,
    CASE
        WHEN c.credit_limit_kurus > 0 AND COALESCE(SUM(le.signed_amount_kurus), 0) > c.credit_limit_kurus
        THEN 1 ELSE 0
    END                                                                             AS is_over_limit
FROM customers c
LEFT JOIN ledger_entries le ON le.customer_id = c.id
GROUP BY c.id;
