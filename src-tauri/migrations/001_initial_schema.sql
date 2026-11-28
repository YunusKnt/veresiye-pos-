-- ============================================================================
-- VeresiyePro — Migration 001: Crash-Safe Immutable Ledger & Draft Recovery
-- Engine: SQLite 3 (WAL + synchronous=FULL + foreign_keys=ON)
-- Monetary unit: signed 64-bit integer KURUŞ (1 TL = 100 kuruş)
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    applied_at  TEXT    NOT NULL
);

-- ----------------------------------------------------------------------------
-- 1. Shop Metadata & Users (Admin / Kasiyer)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shops (
    id          TEXT PRIMARY KEY,              -- UUIDv7
    name        TEXT NOT NULL,
    phone       TEXT,
    address     TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id              TEXT PRIMARY KEY,          -- UUIDv7
    shop_id         TEXT NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
    full_name       TEXT NOT NULL,
    email_or_phone  TEXT NOT NULL UNIQUE,
    role            TEXT NOT NULL CHECK (role IN ('admin', 'kasiyer')),
    pin_hash        TEXT,
    is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- 2. Customers (Cari Hesaplar)
--    NOTE: No mutable balance column! Balance is strictly derived from ledger.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customers (
    id                  TEXT PRIMARY KEY,      -- UUIDv7
    shop_id             TEXT NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
    full_name           TEXT NOT NULL,
    nickname            TEXT NOT NULL DEFAULT '',
    phone               TEXT NOT NULL DEFAULT '',
    address             TEXT NOT NULL DEFAULT '',
    note                TEXT NOT NULL DEFAULT '',
    credit_limit_kurus  INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_kurus >= 0),
    due_days            INTEGER NOT NULL DEFAULT 30 CHECK (due_days >= 0),
    status              TEXT NOT NULL DEFAULT 'aktif'
                            CHECK (status IN ('aktif', 'kara_liste', 'arsiv')),
    created_by          TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_customers_shop_status ON customers(shop_id, status);
CREATE INDEX IF NOT EXISTS idx_customers_full_name   ON customers(full_name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_customers_nickname    ON customers(nickname COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_customers_phone       ON customers(phone);

-- ----------------------------------------------------------------------------
-- 3. Import Batches (for 1-click rollback in Phase 4 Migration Wizard)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS import_batches (
    id              TEXT PRIMARY KEY,          -- UUIDv7
    shop_id         TEXT NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
    source_filename TEXT NOT NULL,
    row_count       INTEGER NOT NULL CHECK (row_count >= 0),
    rolled_back_at  TEXT,
    created_by      TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at      TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- 4. Immutable Append-Only Ledger (Veresiye Defteri)
--    Sign convention:
--      borc      -> signed_amount_kurus > 0  (müşteri borcu artar)
--      tahsilat  -> signed_amount_kurus < 0  (müşteri borcu azalır)
--      devir     -> signed_amount_kurus != 0 (+ borç devri, - alacak devri)
--      yuvarlama -> signed_amount_kurus != 0 (kuruş farkı / yuvarlama)
--      iptal     -> signed_amount_kurus != 0, reverses_entry_id NOT NULL
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ledger_entries (
    id                  TEXT PRIMARY KEY,      -- UUIDv7
    shop_id             TEXT NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
    customer_id         TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
    entry_type          TEXT NOT NULL
                            CHECK (entry_type IN ('borc', 'tahsilat', 'devir', 'iptal', 'yuvarlama')),
    signed_amount_kurus INTEGER NOT NULL CHECK (signed_amount_kurus != 0),
    payment_method      TEXT
                            CHECK (payment_method IS NULL OR payment_method IN ('nakit', 'kart', 'havale')),
    note                TEXT NOT NULL DEFAULT '',
    reverses_entry_id   TEXT REFERENCES ledger_entries(id) ON DELETE RESTRICT,
    import_batch_id     TEXT REFERENCES import_batches(id) ON DELETE RESTRICT,
    created_by          TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    device_id           TEXT NOT NULL,
    created_at          TEXT NOT NULL,

    -- Enforce exact sign semantics at database level
    CHECK (
        (entry_type = 'borc'      AND signed_amount_kurus > 0 AND reverses_entry_id IS NULL) OR
        (entry_type = 'tahsilat'  AND signed_amount_kurus < 0 AND reverses_entry_id IS NULL AND payment_method IS NOT NULL) OR
        (entry_type = 'devir'     AND signed_amount_kurus != 0 AND reverses_entry_id IS NULL) OR
        (entry_type = 'yuvarlama' AND signed_amount_kurus != 0 AND reverses_entry_id IS NULL) OR
        (entry_type = 'iptal'     AND signed_amount_kurus != 0 AND reverses_entry_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_ledger_customer_created ON ledger_entries(customer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ledger_shop_created     ON ledger_entries(shop_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ledger_import_batch     ON ledger_entries(import_batch_id) WHERE import_batch_id IS NOT NULL;

-- Prevent double-voiding the exact same ledger entry
CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_reverses_once
    ON ledger_entries(reverses_entry_id)
    WHERE reverses_entry_id IS NOT NULL;

-- HARD IMMUTABILITY: Block UPDATE and DELETE on ledger_entries at SQLite engine level
CREATE TRIGGER IF NOT EXISTS trg_ledger_no_update
BEFORE UPDATE ON ledger_entries
BEGIN
    SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: ledger_entries cannot be updated; insert an iptal reversal entry instead.');
END;

CREATE TRIGGER IF NOT EXISTS trg_ledger_no_delete
BEFORE DELETE ON ledger_entries
BEGIN
    SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: ledger_entries cannot be deleted; insert an iptal reversal entry instead.');
END;

-- ----------------------------------------------------------------------------
-- 5. Optional Itemized Lines for Debt Entries (Ekmek, Süt, Sigara, Barkod)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ledger_items (
    id                  TEXT PRIMARY KEY,      -- UUIDv7
    ledger_entry_id     TEXT NOT NULL REFERENCES ledger_entries(id) ON DELETE RESTRICT,
    product_name        TEXT NOT NULL,
    barcode             TEXT NOT NULL DEFAULT '',
    quantity            REAL NOT NULL CHECK (quantity > 0),
    unit_price_kurus    INTEGER NOT NULL CHECK (unit_price_kurus >= 0),
    line_total_kurus    INTEGER NOT NULL CHECK (line_total_kurus > 0)
);

CREATE INDEX IF NOT EXISTS idx_ledger_items_entry ON ledger_items(ledger_entry_id);

CREATE TRIGGER IF NOT EXISTS trg_ledger_items_no_update
BEFORE UPDATE ON ledger_items
BEGIN
    SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: ledger_items cannot be updated.');
END;

CREATE TRIGGER IF NOT EXISTS trg_ledger_items_no_delete
BEFORE DELETE ON ledger_items
BEGIN
    SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: ledger_items cannot be deleted.');
END;

-- ----------------------------------------------------------------------------
-- 6. Derived Customer Balances View (Single Source of Truth)
-- ----------------------------------------------------------------------------
CREATE VIEW IF NOT EXISTS v_customer_balances AS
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
    COALESCE(SUM(CASE WHEN le.signed_amount_kurus > 0 THEN le.signed_amount_kurus ELSE 0 END), 0)
                                                                                    AS total_debit_kurus,
    COALESCE(SUM(CASE WHEN le.signed_amount_kurus < 0 THEN -le.signed_amount_kurus ELSE 0 END), 0)
                                                                                    AS total_credit_kurus,
    COUNT(le.id)                                                                    AS entry_count,
    MAX(le.created_at)                                                              AS last_tx_at,
    MAX(CASE WHEN le.entry_type = 'tahsilat' THEN le.created_at ELSE NULL END)      AS last_payment_at,
    CASE
        WHEN c.credit_limit_kurus > 0 AND COALESCE(SUM(le.signed_amount_kurus), 0) > c.credit_limit_kurus
        THEN 1 ELSE 0
    END                                                                             AS is_over_limit
FROM customers c
LEFT JOIN ledger_entries le ON le.customer_id = c.id
GROUP BY c.id;

-- ----------------------------------------------------------------------------
-- 7. Crash-Recovery Draft Table (Auto-saved <= 300ms on keystroke)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS draft_recovery (
    draft_key       TEXT PRIMARY KEY,          -- e.g. 'quick_debt', 'quick_collection', 'customer_form'
    form_type       TEXT NOT NULL CHECK (form_type IN ('borc', 'tahsilat', 'musteri')),
    customer_id     TEXT REFERENCES customers(id) ON DELETE SET NULL,
    payload_json    TEXT NOT NULL,             -- Full unsaved form snapshot
    operator_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_at      TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- 8. Transactional Outbox Queue (Offline-First Cloud Sync for Phase 3)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS outbox_events (
    id              TEXT PRIMARY KEY,          -- UUIDv7
    shop_id         TEXT NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
    entity_type     TEXT NOT NULL CHECK (entity_type IN ('customer', 'ledger_entry', 'import_batch')),
    entity_id       TEXT NOT NULL,
    operation       TEXT NOT NULL CHECK (operation IN ('upsert', 'append')),
    payload_json    TEXT NOT NULL,
    sync_status     TEXT NOT NULL DEFAULT 'pending'
                        CHECK (sync_status IN ('pending', 'synced', 'failed')),
    retry_count     INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT,
    created_at      TEXT NOT NULL,
    synced_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events(sync_status, created_at);

-- ----------------------------------------------------------------------------
-- 9. Local Sync & Backup State Key-Value Store
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_meta (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
