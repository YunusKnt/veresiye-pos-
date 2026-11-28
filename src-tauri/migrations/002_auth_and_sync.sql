-- ============================================================================
-- VeresiyePro — Migration 002: Offline Auth, 4-Digit PIN & Cloud Sync State
-- ============================================================================

ALTER TABLE users ADD COLUMN password_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN password_salt TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN pin_salt      TEXT NOT NULL DEFAULT '';

-- Encrypted cached session tokens so the shop can log in & work offline
CREATE TABLE IF NOT EXISTS auth_sessions (
    id                      TEXT PRIMARY KEY,  -- UUIDv7
    user_id                 TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shop_id                 TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    encrypted_token_b64     TEXT NOT NULL,     -- AES-256-GCM ciphertext
    nonce_b64               TEXT NOT NULL,     -- 96-bit GCM nonce
    expires_at              TEXT NOT NULL,
    last_online_verified_at TEXT,
    created_at              TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

-- Per-shop cloud sync configuration & cursor tracking
CREATE TABLE IF NOT EXISTS sync_state (
    shop_id             TEXT PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
    supabase_url        TEXT NOT NULL DEFAULT '',
    supabase_anon_key   TEXT NOT NULL DEFAULT '',
    last_pulled_cursor  TEXT NOT NULL DEFAULT '1970-01-01T00:00:00Z',
    last_synced_at      TEXT,
    status              TEXT NOT NULL DEFAULT 'offline'
                            CHECK (status IN ('synced', 'offline', 'syncing', 'error')),
    last_error          TEXT,
    updated_at          TEXT NOT NULL
);
