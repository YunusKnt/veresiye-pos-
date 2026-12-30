pub mod auth;
pub mod backup;
pub mod commands;
pub mod db;
pub mod drafts;
pub mod error;
pub mod exa_import;
pub mod ledger;
pub mod migration;
pub mod mobile;
pub mod models;
pub mod receipt;
pub mod reports;
pub mod sync;

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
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
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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

            let mut conn = open_crash_safe_db(&db_path)
                .expect("Cokme-guvenli SQLite veritabani acilamadi");
            let (shop_id, _admin_id, device_id) = bootstrap_local_shop(
                &mut conn,
                "VeresiyePro Market",
                "Isletme Sahibi",
                "admin@local",
            )
            .expect("Varsayilan isletme olusturulamadi");

            let _ = backup::ensure_daily_backup(&conn, &backup_dir);

            let token_path = data_dir.join("telefon_anahtari.txt");
            // Preserve seamless phone access on existing upgraded installs that already had a token file,
            // while keeping fresh installs secure-by-default (off until enabled in MobileAccessModal).
            let had_existing_token = token_path.exists();
            let saved_mobile_enabled: Option<String> = conn
                .query_row(
                    "SELECT value FROM app_meta WHERE key = 'mobile_server_enabled'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            let mobile_enabled = match saved_mobile_enabled.as_deref() {
                Some("1") => true,
                Some("0") => false,
                _ => had_existing_token,
            };
            let saved_allow_locked: Option<String> = conn
                .query_row(
                    "SELECT value FROM app_meta WHERE key = 'mobile_allow_when_locked'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            let allow_when_locked = match saved_allow_locked.as_deref() {
                Some("0") => false,
                _ => true,
            };

            app.manage(mobile::MobileState {
                token: Mutex::new(mobile::load_or_create_token(&token_path)),
                token_path,
                error: Mutex::new(None),
                enabled: AtomicBool::new(mobile_enabled),
                allow_when_locked: AtomicBool::new(allow_when_locked),
                desktop_unlocked: AtomicBool::new(false),
                ip_failures: Mutex::new(HashMap::new()),
            });

            app.manage(AppState {
                conn: Mutex::new(conn),
                db_path,
                backup_dir,
                device_id,
            });
            mobile::start(app.handle().clone());

            // Windows System Tray icon for 1-click reopen
            let open_item =
                MenuItem::with_id(app, "open", "VeresiyePro'yu Aç", true, None::<&str>)?;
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

            // Background offline-first outbox sync worker (dedicated OS thread — never blocks Tokio runtime)
            let sync_handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(30));
                let state = sync_handle.state::<AppState>();
                let _ = tauri::async_runtime::block_on(sync::run_sync_cycle(&state.conn, &shop_id));
            });

            // Background daily auto-backup scheduler (dedicated OS thread — checks hourly)
            let backup_handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(3600));
                let state = backup_handle.state::<AppState>();
                if let Ok(conn) = state.conn.lock() {
                    let _ = backup::ensure_daily_backup(&conn, &state.backup_dir);
                };
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let state = window.state::<AppState>();
                if let Ok(conn) = state.conn.lock() {
                    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                    let _ = backup::save_instant_tx_snapshot(&conn, &state.backup_dir);
                };
            }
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
            commands::preview_exa_backup,
            commands::import_exa_backup,
            commands::rollback_import_batch,
            commands::list_import_batches,
            commands::export_full_shop_json,
            commands::get_period_report,
            commands::get_dashboard_summary,
            commands::list_customers_with_balances,
            commands::create_customer,
            commands::update_customer,
            commands::delete_customer,
            commands::get_customer_balance,
            commands::record_debt,
            commands::record_collection,
            commands::record_opening_balance,
            commands::write_off_small_change,
            commands::edit_ledger_entry,
            commands::void_ledger_entry,
            commands::list_customer_ledger,
            commands::upsert_draft,
            commands::list_recoverable_drafts,
            commands::discard_draft,
            commands::create_manual_backup,
            commands::list_local_backups,
            commands::restore_from_backup,
            commands::export_backup_base64,
            commands::restore_from_backup_base64,
            commands::get_backup_settings,
            commands::save_backup_settings,
            commands::safe_flush_and_backup,
            commands::open_whatsapp_target,
            commands::open_backup_folder,
            commands::detect_cloud_drive_dir,
            commands::open_pdf_folder,
            commands::save_html_as_pdf,
            commands::save_excel_and_open,
            commands::list_printers,
            commands::print_receipt,
            commands::mobile_access_info,
            commands::mobile_reset_token,
            commands::mobile_allow_firewall,
            commands::mobile_set_enabled,
            commands::mobile_set_allow_when_locked,
            commands::set_desktop_lock_state,
            commands::is_default_pin,
            commands::change_pin,
            commands::any_default_password,
            commands::change_password,
            commands::save_text_download,
            commands::save_backup_to_downloads,
            commands::open_file_path,
            commands::show_in_folder,
            commands::list_report_archive,
            commands::delete_report_archive_item,
            commands::get_shop_settings,
            commands::update_shop_settings,
        ])
        .run(tauri::generate_context!())
        .expect("VeresiyePro baslatilirken hata olustu");
}
