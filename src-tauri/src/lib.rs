pub mod auth;
pub mod backup;
pub mod commands;
pub mod db;
pub mod drafts;
pub mod error;
pub mod exa;
pub mod gdrive;
pub mod ledger;
pub mod migration;
pub mod models;
pub mod reports;
pub mod sync;

use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};
use tauri_plugin_autostart::MacosLauncher;

use crate::db::{bootstrap_local_shop, open_crash_safe_db, AppState};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("App data dizini alinamadi");
            let db_path = data_dir.join("veresiye.db");
            let backup_dir = data_dir.join("backups");
            // Second, user-visible copy (Belgeler\VeresiyePro Yedek) so backups survive an AppData wipe.
            let mirror_dir = app
                .path()
                .document_dir()
                .ok()
                .map(|d| d.join("VeresiyePro Yedek"));

            // Otomatik güncelleyici: çalışma anında kaydedilir; imza anahtarı (pubkey) henüz
            // yapılandırılmamışsa hata yok sayılır ve uygulama yine normal açılır.
            let _ = app.handle().plugin(tauri_plugin_updater::Builder::new().build());
            let _ = app.handle().plugin(tauri_plugin_process::init());

            let mut conn = open_crash_safe_db(&db_path)
                .expect("Cokme-guvenli SQLite veritabani acilamadi");
            let (shop_id, _admin_id, device_id) = bootstrap_local_shop(
                &mut conn,
                "Varsayilan Market",
                "Isletme Sahibi",
                "admin@local",
            )
            .expect("Varsayilan isletme olusturulamadi");

            // Take a snapshot on startup when the last one is older than 30 minutes.
            let _ = backup::ensure_periodic_backup(&conn, &backup_dir, mirror_dir.as_deref(), 1800);

            app.manage(AppState {
                conn: Mutex::new(conn),
                db_path,
                backup_dir,
                mirror_dir,
                device_id,
            });

            // Windows System Tray icon for 1-click reopen
            let open_item = MenuItem::with_id(app, "open", "VeresiyePro'yu Aç", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Çıkış", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &quit_item])?;

            let _tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("VeresiyePro — Veresiye Takip")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            // Background offline-first outbox sync worker (every 30s)
            let sync_handle = app.handle().clone();
            // NOT: Async havuzda std::thread::sleep kullanmak havuzdaki iş parçacıklarını bloke edip
            // arayüzün hiç yüklenmemesine yol açar (az çekirdekli PC'ler). Ayrı OS thread kullanıyoruz.
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(30));
                let state = sync_handle.state::<AppState>();
                let _ = tauri::async_runtime::block_on(sync::run_sync_cycle(&state.conn, &shop_id));
            });

            // Automatic backups: checked every 5 minutes, a snapshot is taken at least every 30 minutes.
            let backup_handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(300));
                let state = backup_handle.state::<AppState>();
                if let Ok(conn) = state.conn.lock() {
                    let _ = backup::ensure_periodic_backup(
                        &conn,
                        &state.backup_dir,
                        state.mirror_dir.as_deref(),
                        1800,
                    );
                };
                // Google Drive: bağlıysa ve son yüklemeden 60 dk geçtiyse en yeni yedeği yükle.
                let due = state
                    .conn
                    .lock()
                    .map(|c| gdrive::upload_due(&c, 3600))
                    .unwrap_or(false);
                if due {
                    if let Ok(list) = backup::list_local_backups(&state.backup_dir) {
                        if let Some(latest) = list.into_iter().next() {
                            let _ = tauri::async_runtime::block_on(gdrive::upload_file(
                                &state.conn,
                                std::path::Path::new(&latest.path),
                            ));
                        }
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_db_health,
            commands::get_session_context,
            commands::restore_cached_session,
            commands::login_with_password,
            commands::unlock_with_pin,
            commands::logout,
            commands::create_cashier_user,
            commands::configure_cloud_sync,
            commands::get_sync_status,
            commands::sync_now,
            commands::commit_import_batch,
            commands::rollback_import_batch,
            commands::list_import_batches,
            commands::export_full_shop_json,
            commands::get_period_report,
            commands::get_dashboard_summary,
            commands::list_customers_with_balances,
            commands::create_customer,
            commands::update_customer,
            commands::get_customer_balance,
            commands::record_debt,
            commands::record_collection,
            commands::record_opening_balance,
            commands::write_off_small_change,
            commands::void_ledger_entry,
            commands::edit_ledger_entry,
            commands::list_customer_ledger,
            commands::upsert_draft,
            commands::list_recoverable_drafts,
            commands::discard_draft,
            commands::create_manual_backup,
            commands::export_backup_base64,
            commands::get_backup_status,
            commands::get_extra_backup_dir,
            commands::get_owner_whatsapp,
            commands::read_exa_backup,
            commands::set_owner_whatsapp,
            commands::restore_from_upload,
            commands::get_backup_summary,
            commands::stage_uploaded_backup,
            commands::gdrive_status,
            commands::gdrive_start_auth,
            commands::gdrive_finish_auth,
            commands::gdrive_disconnect,
            commands::gdrive_upload_latest,
            commands::gdrive_list_backups,
            commands::gdrive_download_backup,
            commands::set_extra_backup_dir,
            commands::list_local_backups,
            commands::restore_from_backup,
        ])
        .run(tauri::generate_context!())
        .expect("VeresiyePro baslatilirken hata olustu");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{CreateCashierInput, LoginPasswordInput, UnlockPinInput};
    use crate::db::{
        bootstrap_local_shop, new_uuid_v7, now_iso8601, open_crash_safe_db,
        verify_crash_safety_pragmas,
    };
    use crate::migration::{CommitImportInput, DuplicateStrategy, ImportRowInput};
    use crate::models::{CreateCustomerInput, PaymentMethod, RecordCollectionInput, RecordDebtInput};
    use crate::sync::{RemoteCustomerPayload, RemoteLedgerEntryPayload};
    use tempfile::TempDir;

    fn setup_test_env() -> (TempDir, rusqlite::Connection, String, String, String) {
        let dir = TempDir::new().expect("tempdir");
        let db_path = dir.path().join("test_veresiye.db");
        let mut conn = open_crash_safe_db(&db_path).expect("open db");
        let (shop_id, admin_id, device_id) =
            bootstrap_local_shop(&mut conn, "Test Bakkali", "Ahmet Usta", "05551112233")
                .expect("bootstrap");
        (dir, conn, shop_id, admin_id, device_id)
    }

    #[test]
    fn test_last_op_backup_overwrites_and_copies_to_extra_dir() {
        let (dir, mut conn, shop_id, admin_id, _device_id) = setup_test_env();
        let backup_dir = dir.path().join("backups");
        let extra_dir = dir.path().join("drive");

        let first = backup::write_last_op_backup(&conn, &backup_dir, None, Some(&extra_dir))
            .expect("last op 1");
        assert!(first.ends_with(backup::LAST_OP_BACKUP_NAME));

        ledger::create_customer(
            &mut conn,
            CreateCustomerInput {
                shop_id: shop_id.clone(),
                full_name: "Yeni Cari".to_string(),
                nickname: None,
                phone: None,
                address: None,
                note: None,
                credit_limit_kurus: 0,
                due_days: 30,
                created_by: admin_id.clone(),
            },
        )
        .expect("cust");

        // Second call must overwrite the same file (VACUUM INTO alone would refuse).
        let second = backup::write_last_op_backup(&conn, &backup_dir, None, Some(&extra_dir))
            .expect("last op 2");
        assert_eq!(first, second);
        let snap = rusqlite::Connection::open(&second).expect("open snapshot");
        let n: i64 = snap
            .query_row(
                "SELECT COUNT(*) FROM customers WHERE full_name = 'Yeni Cari'",
                [],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(n, 1);
        assert!(!backup_dir.join("veresiye_son_islem_yedek.tmp").exists());

        // Copy to the extra folder runs on a background thread.
        let copied = extra_dir.join(backup::LAST_OP_BACKUP_NAME);
        for _ in 0..50 {
            if copied.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert!(copied.exists());
        // The rolling file must never show up as a restorable "history" entry or get pruned.
        assert!(backup::list_local_backups(&backup_dir).unwrap().is_empty());
        backup::prune_tiered(&backup_dir).unwrap();
        assert!(second.exists());
    }

    #[test]
    fn test_import_with_history_keeps_balance_dates_and_is_not_duplicated() {
        use crate::migration::ImportHistoryEntry;
        let (_dir, mut conn, shop_id, admin_id, device_id) = setup_test_env();
        let entry = |t: &str, amt: i64, at: &str| ImportHistoryEntry {
            entry_type: t.to_string(),
            signed_amount_kurus: amt,
            note: String::new(),
            created_at: at.to_string(),
        };
        let mk_rows = || {
            vec![
                ImportRowInput {
                    full_name: "Eski Cari".into(),
                    balance_kurus: 75_050,
                    credit_limit_kurus: Some(1_000_000),
                    archived: Some(true),
                    history: Some(vec![
                        entry("borc", 100_050, "2025-01-05T08:00:00+00:00"),
                        entry("tahsilat", -25_000, "2025-02-01T09:30:00+00:00"),
                    ]),
                    ..Default::default()
                },
                // Aynı adlı ikinci kart ayrı cari olarak gelir.
                ImportRowInput {
                    full_name: "Eski Cari".into(),
                    history: Some(vec![entry("borc", 500, "2025-03-01T08:00:00+00:00")]),
                    ..Default::default()
                },
            ]
        };
        let input = |rows| CommitImportInput {
            shop_id: shop_id.clone(),
            source_filename: "t.exa".into(),
            duplicate_strategy: DuplicateStrategy::Merge,
            rows,
            actor_user_id: admin_id.clone(),
            device_id: device_id.clone(),
        };
        let res = crate::migration::commit_import_batch(&mut conn, input(mk_rows())).expect("commit");
        assert_eq!(res.created_customers, 2);
        assert_eq!(res.ledger_entries_created, 3);

        let (status, limit): (String, i64) = conn
            .query_row(
                "SELECT status, credit_limit_kurus FROM customers WHERE shop_id = ?1 AND credit_limit_kurus > 0",
                [&shop_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "arsiv");
        assert_eq!(limit, 1_000_000);
        let total: i64 = conn
            .query_row("SELECT SUM(signed_amount_kurus) FROM ledger_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total, 75_550);
        let first_at: String = conn
            .query_row("SELECT MIN(created_at) FROM ledger_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(first_at, "2025-01-05T08:00:00+00:00");

        // Aynı dosya ikinci kez içe aktarılırsa geçmiş çiftlenmez: mevcut cariler atlanır.
        let again = crate::migration::commit_import_batch(&mut conn, input(mk_rows())).expect("again");
        assert_eq!(again.created_customers, 0);
        assert_eq!(again.skipped_rows, 2);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM ledger_entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn test_daily_auto_backup_idempotent_and_restore() {
        let (dir, mut conn, shop_id, admin_id, device_id) = setup_test_env();
        let backup_dir = dir.path().join("backups");

        // 1st call today creates snapshot; 2nd call today is a no-op
        let first = backup::ensure_daily_backup(&conn, &backup_dir).expect("daily 1");
        assert!(first.is_some());
        let second = backup::ensure_daily_backup(&conn, &backup_dir).expect("daily 2");
        assert!(second.is_none());

        let snap_path = first.unwrap();
        // Add a new customer AFTER snapshot, then restore snapshot -> customer disappears cleanly
        let cust = ledger::create_customer(
            &mut conn,
            CreateCustomerInput {
                shop_id: shop_id.clone(),
                full_name: "Sonradan Eklenen".to_string(),
                nickname: None,
                phone: None,
                address: None,
                note: None,
                credit_limit_kurus: 0,
                due_days: 30,
                created_by: admin_id.clone(),
            },
        )
        .expect("cust");
        assert!(ledger::get_customer_balance(&conn, &cust.customer_id).is_ok());

        backup::restore_from_backup(&mut conn, &backup_dir, &snap_path, &admin_id)
            .expect("restore");
        assert!(ledger::get_customer_balance(&conn, &cust.customer_id).is_err());

        // Suppress unused warnings in minimal test harness
        let _ = (
            verify_crash_safety_pragmas(&conn),
            device_id,
            LoginPasswordInput {
                email_or_phone: String::new(),
                password: String::new(),
            },
            UnlockPinInput {
                user_id: String::new(),
                pin: String::new(),
            },
            CreateCashierInput {
                admin_user_id: String::new(),
                shop_id: String::new(),
                full_name: String::new(),
                email_or_phone: String::new(),
                password: String::new(),
                pin: String::new(),
            },
            CommitImportInput {
                shop_id: String::new(),
                source_filename: String::new(),
                duplicate_strategy: DuplicateStrategy::Merge,
                rows: vec![ImportRowInput::default()],
                actor_user_id: String::new(),
                device_id: String::new(),
            },
            RecordDebtInput {
                shop_id: String::new(),
                customer_id: String::new(),
                amount_kurus: 0,
                note: None,
                items: vec![],
                created_by: String::new(),
                device_id: String::new(),
            },
            RecordCollectionInput {
                shop_id: String::new(),
                customer_id: String::new(),
                amount_kurus: 0,
                payment_method: PaymentMethod::Nakit,
                note: None,
                created_by: String::new(),
                device_id: String::new(),
            },
            RemoteCustomerPayload {
                id: new_uuid_v7(),
                shop_id: String::new(),
                full_name: String::new(),
                nickname: String::new(),
                phone: String::new(),
                address: String::new(),
                note: String::new(),
                credit_limit_kurus: 0,
                due_days: 30,
                status: String::new(),
                created_by: String::new(),
                created_at: now_iso8601(),
                updated_at: now_iso8601(),
            },
            RemoteLedgerEntryPayload {
                id: new_uuid_v7(),
                shop_id: String::new(),
                customer_id: String::new(),
                entry_type: String::new(),
                signed_amount_kurus: 1,
                payment_method: None,
                note: String::new(),
                reverses_entry_id: None,
                import_batch_id: None,
                created_by: String::new(),
                device_id: String::new(),
                created_at: now_iso8601(),
            },
        );
    }
}
