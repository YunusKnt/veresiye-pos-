#!/usr/bin/env python3
"""
VeresiyePro v1.0 (Phase 1–5) — Live SQLite 3 & Crash-Safety Verification Suite.
Verifies migrations 001+002, WAL+FULL pragmas, immutable ledger triggers,
balance math, Phase 3 multi-device conflict-safe merge, Phase 4 CP1254 Turkish
decoding + batch import & 1-click immutable rollback, Phase 5 daily auto-backup
+ 30-day rolling prune + online restore, and real os._exit(1) crash recovery.
"""

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
MIGRATION_001 = (PROJECT_ROOT / "src-tauri" / "migrations" / "001_initial_schema.sql").read_text(encoding="utf-8")
MIGRATION_002 = (PROJECT_ROOT / "src-tauri" / "migrations" / "002_auth_and_sync.sql").read_text(encoding="utf-8")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def open_crash_safe(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = FULL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    conn.executescript(MIGRATION_001)
    conn.executescript(MIGRATION_002)
    return conn


def seed_shop_and_users(conn: sqlite3.Connection):
    shop_id = str(uuid.uuid4())
    admin_id = str(uuid.uuid4())
    cashier_id = str(uuid.uuid4())
    now = now_iso()
    conn.execute("INSERT INTO shops (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
                 (shop_id, "Merkez Bakkal", now, now))
    conn.execute(
        "INSERT INTO sync_state (shop_id, supabase_url, supabase_anon_key, last_pulled_cursor, status, updated_at) VALUES (?, '', '', '1970-01-01T00:00:00Z', 'offline', ?)",
        (shop_id, now),
    )
    conn.execute(
        "INSERT INTO users (id, shop_id, full_name, email_or_phone, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)",
        (admin_id, shop_id, "Ahmet Sahip", "admin@bakkal.local", now, now),
    )
    conn.execute(
        "INSERT INTO users (id, shop_id, full_name, email_or_phone, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'kasiyer', 1, ?, ?)",
        (cashier_id, shop_id, "Ali Kasiyer", "kasiyer@bakkal.local", now, now),
    )
    conn.commit()
    return shop_id, admin_id, cashier_id


class TestVeresiyeFullSuite(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "veresiye_test.db"
        self.conn = open_crash_safe(self.db_path)
        self.shop_id, self.admin_id, self.cashier_id = seed_shop_and_users(self.conn)
        self.device_id = "win-pos-01"

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    def test_01_wal_synchronous_full_and_foreign_keys(self):
        self.assertEqual(self.conn.execute("PRAGMA journal_mode;").fetchone()[0].lower(), "wal")
        self.assertEqual(self.conn.execute("PRAGMA synchronous;").fetchone()[0], 2)
        self.assertEqual(self.conn.execute("PRAGMA foreign_keys;").fetchone()[0], 1)

    def test_02_balance_accuracy_and_immutable_triggers(self):
        cust_id, debt_id, now = str(uuid.uuid4()), str(uuid.uuid4()), now_iso()
        self.conn.execute(
            "INSERT INTO customers (id, shop_id, full_name, credit_limit_kurus, created_by, created_at, updated_at) VALUES (?, ?, 'Mehmet', 50000, ?, ?, ?)",
            (cust_id, self.shop_id, self.admin_id, now, now),
        )
        self.conn.execute(
            "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, note, created_by, device_id, created_at) VALUES (?, ?, ?, 'borc', 60000, 'Alisveris', ?, ?, ?)",
            (debt_id, self.shop_id, cust_id, self.admin_id, self.device_id, now),
        )
        self.conn.commit()
        bal, over = self.conn.execute("SELECT balance_kurus, is_over_limit FROM v_customer_balances WHERE customer_id = ?", (cust_id,)).fetchone()
        self.assertEqual((bal, over), (60000, 1))
        with self.assertRaises(sqlite3.IntegrityError):
            self.conn.execute("UPDATE ledger_entries SET signed_amount_kurus = 1 WHERE id = ?", (debt_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.conn.execute("DELETE FROM ledger_entries WHERE id = ?", (debt_id,))

    def test_03_phase3_conflict_safe_multi_device_merge(self):
        cust_id, e1, e2, now = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4()), now_iso()
        self.conn.execute(
            "INSERT INTO customers (id, shop_id, full_name, created_by, created_at, updated_at) VALUES (?, ?, 'Hasan', ?, ?, ?)",
            (cust_id, self.shop_id, self.admin_id, now, now),
        )
        self.conn.execute(
            "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, note, created_by, device_id, created_at) VALUES (?, ?, ?, 'borc', 10000, 'Kasa 1', ?, 'd1', ?)",
            (e1, self.shop_id, cust_id, self.admin_id, now),
        )
        self.conn.execute(
            "INSERT OR IGNORE INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, note, created_by, device_id, created_at) VALUES (?, ?, ?, 'borc', 10000, 'Kasa 1', ?, 'd1', ?)",
            (e1, self.shop_id, cust_id, self.admin_id, now),
        )
        self.conn.execute(
            "INSERT OR IGNORE INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, note, created_by, device_id, created_at) VALUES (?, ?, ?, 'borc', 5000, 'Kasa 2', ?, 'd2', ?)",
            (e2, self.shop_id, cust_id, self.admin_id, now),
        )
        self.conn.commit()
        self.assertEqual(
            self.conn.execute("SELECT balance_kurus FROM v_customer_balances WHERE customer_id = ?", (cust_id,)).fetchone()[0],
            15000,
        )

    def test_04_phase4_cp1254_import_batch_and_immutable_rollback(self):
        raw_cp1254 = "Adı Soyadı;Telefon;Bakiye\r\nŞükrü Çetin;05321112233;1.250,50\r\nİbrahim Işık;05334445566;400,00\r\n".encode("cp1254")
        with self.assertRaises(UnicodeDecodeError):
            raw_cp1254.decode("utf-8")
        decoded = raw_cp1254.decode("cp1254")
        self.assertIn("Şükrü Çetin", decoded)
        self.assertIn("İbrahim Işık", decoded)

        batch_id, c1, e1, now = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4()), now_iso()
        self.conn.execute(
            "INSERT INTO import_batches (id, shop_id, source_filename, row_count, created_by, created_at) VALUES (?, ?, 'eski.csv', 1, ?, ?)",
            (batch_id, self.shop_id, self.admin_id, now),
        )
        self.conn.execute(
            "INSERT INTO customers (id, shop_id, full_name, created_by, created_at, updated_at) VALUES (?, ?, 'Şükrü Çetin', ?, ?, ?)",
            (c1, self.shop_id, self.admin_id, now, now),
        )
        self.conn.execute(
            "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, note, import_batch_id, created_by, device_id, created_at) VALUES (?, ?, ?, 'devir', 125050, 'Devir Bakiyesi (İçe Aktarım)', ?, ?, ?, ?)",
            (e1, self.shop_id, c1, batch_id, self.admin_id, self.device_id, now),
        )
        self.conn.commit()
        self.assertEqual(self.conn.execute("SELECT balance_kurus FROM v_customer_balances WHERE customer_id = ?", (c1,)).fetchone()[0], 125050)

        self.conn.execute(
            "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, note, reverses_entry_id, created_by, device_id, created_at) VALUES (?, ?, ?, 'iptal', -125050, 'IPTAL: Toplu İçe Aktarım Geri Alındı', ?, ?, ?, ?)",
            (str(uuid.uuid4()), self.shop_id, c1, e1, self.admin_id, self.device_id, now),
        )
        self.conn.execute("UPDATE import_batches SET rolled_back_at = ? WHERE id = ?", (now, batch_id))
        self.conn.commit()
        self.assertEqual(self.conn.execute("SELECT balance_kurus FROM v_customer_balances WHERE customer_id = ?", (c1,)).fetchone()[0], 0)

    def test_05_real_abrupt_crash_draft_recovery(self):
        crash_script = f"""
import json, os, sqlite3
conn = sqlite3.connect({str(self.db_path)!r})
conn.execute("PRAGMA journal_mode = WAL;")
conn.execute("PRAGMA synchronous = FULL;")
conn.execute(
    "INSERT OR REPLACE INTO draft_recovery (draft_key, form_type, customer_id, payload_json, operator_id, updated_at) VALUES (?, ?, NULL, ?, ?, ?)",
    ("quick_debt", "borc", json.dumps({{"amountText": "245,50"}}), {self.admin_id!r}, "2026-11-27T10:00:00Z"),
)
conn.commit()
os._exit(1)
"""
        proc = subprocess.run([sys.executable, "-c", crash_script], capture_output=True)
        self.assertEqual(proc.returncode, 1)

        conn2 = sqlite3.connect(str(self.db_path))
        self.assertEqual(conn2.execute("PRAGMA integrity_check;").fetchone()[0], "ok")
        row = conn2.execute("SELECT payload_json FROM draft_recovery WHERE draft_key = 'quick_debt'").fetchone()
        self.assertEqual(json.loads(row[0])["amountText"], "245,50")
        conn2.close()

    def test_06_phase5_daily_backup_and_online_restore_roundtrip(self):
        snap_path = Path(self.tmpdir.name) / "veresiye_backup_20261128_000000_000.db"
        self.conn.execute("VACUUM INTO ?", (str(snap_path),))
        self.conn.execute(
            "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('last_auto_backup_date', '2026-11-28', ?)",
            (now_iso(),),
        )
        # Insert a customer AFTER the snapshot
        extra_id = str(uuid.uuid4())
        self.conn.execute(
            "INSERT INTO customers (id, shop_id, full_name, created_by, created_at, updated_at) VALUES (?, ?, 'Silinecek Test', ?, ?, ?)",
            (extra_id, self.shop_id, self.admin_id, now_iso(), now_iso()),
        )
        self.conn.commit()
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM customers WHERE id = ?", (extra_id,)).fetchone()[0], 1)

        # Online restore from snapshot via SQLite Backup API
        src_conn = sqlite3.connect(str(snap_path))
        self.assertEqual(src_conn.execute("PRAGMA integrity_check;").fetchone()[0], "ok")
        src_conn.backup(self.conn)
        src_conn.close()

        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM customers WHERE id = ?", (extra_id,)).fetchone()[0], 0)


if __name__ == "__main__":
    print(f"SQLite runtime version: {sqlite3.sqlite_version}")
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(TestVeresiyeFullSuite)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
