//! Telefondan erişim: bilgisayardaki program, telefon tarayıcısına küçük bir sayfa sunar.
//!
//! Veriler yine yalnızca bu bilgisayardaki veritabanında kalır; telefon her işlemi buraya yazar.
//! Dükkân dışından erişim için telefon ve bilgisayarda Tailscale kurulu olmalıdır
//! (Tailscale'in kendi şifreli ağı; program internete açılmaz).
//! Her istek, QR kodla telefona verilen gizli anahtarı (token) taşımak zorundadır.

use std::collections::HashMap;
use std::io::Read;
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tiny_http::{Header, Method, Request, Response, Server};

use crate::auth::constant_time_eq;
use crate::backup;
use crate::db::AppState;
use crate::error::{AppError, AppResult};
use crate::ledger;
use crate::models::{
    CreateCustomerInput, EditLedgerEntryInput, PaymentMethod, RecordCollectionInput,
    RecordDebtInput, VoidEntryInput,
};

pub const PORT: u16 = 8737;
const PAGE: &str = include_str!("mobile.html");
const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

/// Telefon sunucusunun durumu (bilgisayardaki "Telefondan Bağlan" penceresi için).
pub struct MobileState {
    pub token: Mutex<String>,
    pub token_path: PathBuf,
    pub error: Mutex<Option<String>>,
    pub enabled: AtomicBool,
    pub allow_when_locked: AtomicBool,
    pub desktop_unlocked: AtomicBool,
    pub ip_failures: Mutex<HashMap<String, (u32, Option<Instant>)>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MobileAccessInfo {
    pub running: bool,
    pub enabled: bool,
    pub allow_when_locked: bool,
    pub error: Option<String>,
    pub port: u16,
    pub token: String,
    /// Tailscale adresiyle (her yerden) giriş bağlantısı
    pub tailscale_url: Option<String>,
    /// Aynı Wi-Fi'den giriş bağlantısı
    pub lan_url: Option<String>,
}

fn new_token() -> String {
    use rand::RngCore;
    let mut b = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn load_or_create_token(path: &Path) -> String {
    if let Ok(t) = std::fs::read_to_string(path) {
        let t = t.trim().to_string();
        if t.len() >= 32 && t.chars().all(|c| c.is_ascii_hexdigit()) {
            return t;
        }
    }
    let t = new_token();
    let _ = std::fs::write(path, &t);
    t
}

pub fn reset_token(state: &MobileState) -> AppResult<String> {
    let t = new_token();
    std::fs::write(&state.token_path, &t)?;
    *state.token.lock().map_err(|_| AppError::LockPoisoned)? = t.clone();
    Ok(t)
}

/// Hedefe giden rota hangi yerel adresten çıkıyorsa onu döndürür (paket gönderilmez).
fn route_source(target: &str) -> Option<IpAddr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect(target).ok()?;
    let ip = s.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then_some(ip)
}

fn is_tailscale(ip: &IpAddr) -> bool {
    // 100.64.0.0/10
    matches!(ip, IpAddr::V4(v) if v.octets()[0] == 100 && (v.octets()[1] & 0xC0) == 64)
}

pub fn access_info(state: &MobileState) -> AppResult<MobileAccessInfo> {
    let token = state.token.lock().map_err(|_| AppError::LockPoisoned)?.clone();
    let error = state.error.lock().map_err(|_| AppError::LockPoisoned)?.clone();
    let enabled = state.enabled.load(Ordering::Relaxed);
    let allow_when_locked = state.allow_when_locked.load(Ordering::Relaxed);
    let url = |ip: IpAddr| format!("http://{ip}:{PORT}/?t={token}");
    let ts = route_source("100.100.100.100:53").filter(is_tailscale);
    let lan = route_source("8.8.8.8:80").filter(|ip| !is_tailscale(ip));
    Ok(MobileAccessInfo {
        running: error.is_none() && enabled,
        enabled,
        allow_when_locked,
        error,
        port: PORT,
        tailscale_url: ts.map(url),
        lan_url: lan.map(url),
        token,
    })
}

pub fn set_enabled(conn: &Connection, state: &MobileState, enabled: bool) -> AppResult<MobileAccessInfo> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('mobile_server_enabled', ?1, ?2)",
        params![if enabled { "1" } else { "0" }, crate::db::now_iso8601()],
    )?;
    state.enabled.store(enabled, Ordering::Relaxed);
    access_info(state)
}

pub fn set_allow_when_locked(
    conn: &Connection,
    state: &MobileState,
    allow: bool,
) -> AppResult<MobileAccessInfo> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('mobile_allow_when_locked', ?1, ?2)",
        params![if allow { "1" } else { "0" }, crate::db::now_iso8601()],
    )?;
    state.allow_when_locked.store(allow, Ordering::Relaxed);
    access_info(state)
}

/// Güvenlik duvarına yalnızca Özel (Private) ağlar için kalıcı izin ekler.
/// Doğrudan netsh.exe çağırır (cmd.exe / gizli pencere kullanmaz — antivirüs dostu).
pub fn allow_firewall() -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let w = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let rule = "VeresiyePro Telefon";
        let args = format!(
            "advfirewall firewall add rule name=\"{rule}\" dir=in action=allow protocol=TCP localport={PORT} profile=private"
        );
        let (verb, file, params) = (w("runas"), w("netsh.exe"), w(&args));
        let r = unsafe {
            ShellExecuteW(
                null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                params.as_ptr(),
                null(),
                SW_SHOWNORMAL,
            )
        } as isize;
        if r <= 32 {
            return Err(AppError::Validation(
                "Güvenlik duvarı izni verilmedi (onay penceresinde Evet'e basılmalı).".into(),
            ));
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    Ok(())
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let server = match Server::http(("0.0.0.0", PORT)) {
            Ok(s) => s,
            Err(e) => {
                if let Some(ms) = app.try_state::<MobileState>() {
                    if let Ok(mut err) = ms.error.lock() {
                        *err = Some(format!(
                            "Telefon bağlantısı başlatılamadı ({PORT} numaralı kapı kullanımda olabilir): {e}"
                        ));
                    }
                }
                return;
            }
        };
        for req in server.incoming_requests() {
            let app = app.clone();
            // Her istek kısa sürer; veritabanı kilidi zaten sırayla işler.
            std::thread::spawn(move || {
                let (Some(ms), Some(st)) = (app.try_state::<MobileState>(), app.try_state::<AppState>())
                else {
                    respond_json(req, 503, json!({"error": "Program henüz hazır değil"}));
                    return;
                };
                handle(&ms, &st, req, || {
                    let _ = app.emit("mobile-data-changed", ());
                });
            });
        }
    });
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("geçerli başlık")
}

fn respond_json(req: Request, status: u16, body: Value) {
    let resp = Response::from_string(body.to_string())
        .with_status_code(status)
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
        .with_header(header("Cache-Control", "no-store"));
    let _ = req.respond(resp);
}

fn handle(ms: &MobileState, st: &AppState, mut req: Request, on_change: impl Fn()) {
    let url = req.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((url.as_str(), ""));
    let path = path.to_string();
    let query = query.to_string();
    let remote_ip = req
        .remote_addr()
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|| "unknown".to_string());

    if !ms.enabled.load(Ordering::Relaxed) {
        if path.starts_with("/api/") {
            respond_json(
                req,
                503,
                json!({"error": "Telefondan erişim şu an kapalı. Bilgisayarda 'Telefondan Bağlan' penceresinden açabilirsiniz."}),
            );
        } else {
            let _ = req.respond(
                Response::from_string("Telefondan erişim kapalı.")
                    .with_status_code(503)
                    .with_header(header("Content-Type", "text/plain; charset=utf-8")),
            );
        }
        return;
    }

    // Sayfa ve simge herkese açık; veriler değil.
    if req.method() == &Method::Get && (path == "/" || path == "/index.html") {
        let resp = Response::from_string(PAGE)
            .with_header(header("Content-Type", "text/html; charset=utf-8"))
            .with_header(header("Cache-Control", "no-store"));
        let _ = req.respond(resp);
        return;
    }
    if req.method() == &Method::Get && path == "/icon.png" {
        let _ = req.respond(
            Response::from_data(ICON).with_header(header("Content-Type", "image/png")),
        );
        return;
    }
    if !path.starts_with("/api/") {
        let _ = req.respond(Response::from_string("Bulunamadı").with_status_code(404));
        return;
    }

    // Per-IP brute-force protection for invalid mobile tokens
    if let Ok(mut map) = ms.ip_failures.lock() {
        if let Some((_, Some(until))) = map.get(&remote_ip) {
            if Instant::now() < *until {
                respond_json(
                    req,
                    429,
                    json!({"error": "Çok fazla hatalı bağlantı denemesi. 1 dakika sonra tekrar deneyin."}),
                );
                return;
            }
            if let Some(entry) = map.get_mut(&remote_ip) {
                entry.1 = None;
            }
        }
    }

    let given = req
        .headers()
        .iter()
        .find(|h| h.field.equiv("X-Token"))
        .map(|h| h.value.as_str().to_string())
        .unwrap_or_default();
    let expected = ms.token.lock().map(|t| t.clone()).unwrap_or_default();
    if expected.is_empty() || !constant_time_eq(&given, &expected) {
        if let Ok(mut map) = ms.ip_failures.lock() {
            let entry = map.entry(remote_ip).or_insert((0, None));
            entry.0 = entry.0.saturating_add(1);
            if entry.0 >= 10 {
                entry.1 = Some(Instant::now() + Duration::from_secs(60));
            }
        }
        respond_json(
            req,
            401,
            json!({"error": "Bağlantı anahtarı geçersiz. Bilgisayardaki QR kodu yeniden okutun."}),
        );
        return;
    }

    if let Ok(mut map) = ms.ip_failures.lock() {
        map.remove(&remote_ip);
    }

    if !ms.allow_when_locked.load(Ordering::Relaxed)
        && !ms.desktop_unlocked.load(Ordering::Relaxed)
    {
        respond_json(
            req,
            423,
            json!({"error": "Bilgisayar kilitli. Telefondan işlem yapmak için bilgisayarı açın veya 'Kilitliyken erişim' ayarını etkinleştirin."}),
        );
        return;
    }

    let mut body = String::new();
    if req.method() == &Method::Post
        && req.as_reader().take(64 * 1024).read_to_string(&mut body).is_err()
    {
        respond_json(req, 400, json!({"error": "İstek okunamadı"}));
        return;
    }

    let is_write = req.method() == &Method::Post;
    let result = route(st, req.method(), &path, &query, &body);
    match result {
        Ok(v) => {
            if is_write {
                backup::trigger_background_snapshot(st.db_path.clone(), st.backup_dir.clone());
                on_change();
            }
            respond_json(req, 200, v)
        }
        Err(e) => {
            let code = match e {
                AppError::Validation(_) | AppError::Forbidden(_) => 400,
                AppError::NotFound(_) => 404,
                _ => 500,
            };
            respond_json(req, code, json!({"error": e.to_string()}))
        }
    }
}

fn query_param(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == key).then(|| percent_decode(v))
    })
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%')
            .then(|| b.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match (b[i], hex) {
            (b'%', Some(v)) => {
                out.push(v);
                i += 3;
            }
            (b'+', _) => {
                out.push(b' ');
                i += 1;
            }
            (c, _) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

struct Ctx {
    shop_id: String,
    shop_name: String,
    actor_id: String,
    actor_name: String,
}

fn ctx(conn: &Connection) -> AppResult<Ctx> {
    let (shop_id, shop_name): (String, String) =
        conn.query_row("SELECT id, name FROM shops LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let (actor_id, actor_name): (String, String) = conn
        .query_row(
            "SELECT id, full_name FROM users WHERE shop_id = ?1 AND is_active = 1
             ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, rowid LIMIT 1",
            params![shop_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Kullanıcı bulunamadı".into()))?;
    Ok(Ctx { shop_id, shop_name, actor_id, actor_name })
}

#[derive(Deserialize)]
struct EntryBody {
    customer_id: Option<String>,
    entry_id: Option<String>,
    amount_kurus: Option<i64>,
    note: Option<String>,
    method: Option<String>,
    full_name: Option<String>,
    phone: Option<String>,
}

fn parse<T: for<'a> Deserialize<'a>>(body: &str) -> AppResult<T> {
    serde_json::from_str(body).map_err(|e| AppError::Validation(format!("Geçersiz istek: {e}")))
}

fn need<T>(v: Option<T>, what: &str) -> AppResult<T> {
    v.ok_or_else(|| AppError::Validation(format!("{what} eksik")))
}

fn clean_note(n: Option<String>) -> Option<String> {
    n.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn route(st: &AppState, method: &Method, path: &str, query: &str, body: &str) -> AppResult<Value> {
    let mut conn = st.conn.lock().map_err(|_| AppError::LockPoisoned)?;
    let c = ctx(&conn)?;
    let device_id = st.device_id.clone();
    let j = |v: &dyn erased::Ser| v.to_json();

    match (method, path) {
        (Method::Get, "/api/info") => Ok(json!({"shop_name": c.shop_name, "user_name": c.actor_name})),
        (Method::Get, "/api/customers") => {
            let q = query_param(query, "q");
            let list = ledger::list_customers_with_balances(&conn, &c.shop_id, q.as_deref(), None)?;
            Ok(j(&list))
        }
        (Method::Get, "/api/ledger") => {
            let id = need(query_param(query, "customer_id"), "Müşteri")?;
            let customer = ledger::get_customer_balance(&conn, &id)?;
            let entries = ledger::list_customer_ledger(&conn, &id)?;
            Ok(json!({"customer": j(&customer), "entries": j(&entries)}))
        }
        (Method::Post, "/api/debt") => {
            let b: EntryBody = parse(body)?;
            let e = ledger::record_debt(
                &mut conn,
                RecordDebtInput {
                    shop_id: c.shop_id,
                    customer_id: need(b.customer_id, "Müşteri")?,
                    amount_kurus: need(b.amount_kurus, "Tutar")?,
                    note: clean_note(b.note),
                    items: Vec::new(),
                    created_by: c.actor_id,
                    device_id,
                },
            )?;
            Ok(j(&e))
        }
        (Method::Post, "/api/collection") => {
            let b: EntryBody = parse(body)?;
            let method = match b.method.as_deref().unwrap_or("nakit") {
                "kart" => PaymentMethod::Kart,
                "havale" => PaymentMethod::Havale,
                _ => PaymentMethod::Nakit,
            };
            let e = ledger::record_collection(
                &mut conn,
                RecordCollectionInput {
                    shop_id: c.shop_id,
                    customer_id: need(b.customer_id, "Müşteri")?,
                    amount_kurus: need(b.amount_kurus, "Tutar")?,
                    payment_method: method,
                    note: clean_note(b.note),
                    created_by: c.actor_id,
                    device_id,
                },
            )?;
            Ok(j(&e))
        }
        (Method::Post, "/api/edit") => {
            let b: EntryBody = parse(body)?;
            let method = match b.method.as_deref() {
                Some("kart") => Some(PaymentMethod::Kart),
                Some("havale") => Some(PaymentMethod::Havale),
                Some("nakit") => Some(PaymentMethod::Nakit),
                _ => None,
            };
            let e = ledger::edit_ledger_entry(
                &mut conn,
                EditLedgerEntryInput {
                    shop_id: c.shop_id,
                    target_entry_id: need(b.entry_id, "Kayıt")?,
                    new_amount_kurus: need(b.amount_kurus, "Tutar")?,
                    new_note: clean_note(b.note),
                    payment_method: method,
                    new_created_at: None,
                    actor_user_id: c.actor_id,
                    device_id,
                },
            )?;
            Ok(j(&e))
        }
        (Method::Post, "/api/void") => {
            let b: EntryBody = parse(body)?;
            let e = ledger::void_ledger_entry(
                &mut conn,
                VoidEntryInput {
                    shop_id: c.shop_id,
                    target_entry_id: need(b.entry_id, "Kayıt")?,
                    reason: "Telefondan silindi".into(),
                    actor_user_id: c.actor_id,
                    device_id,
                },
            )?;
            Ok(j(&e))
        }
        (Method::Post, "/api/customer") => {
            let b: EntryBody = parse(body)?;
            let name = need(b.full_name, "Müşteri adı")?;
            let cb = ledger::create_customer(
                &mut conn,
                CreateCustomerInput {
                    shop_id: c.shop_id,
                    full_name: name.trim().to_string(),
                    nickname: None,
                    phone: clean_note(b.phone),
                    address: None,
                    note: None,
                    credit_limit_kurus: 100_000,
                    due_days: 30,
                    created_by: c.actor_id,
                },
            )?;
            Ok(j(&cb))
        }
        _ => Err(AppError::NotFound("Böyle bir işlem yok".into())),
    }
}

mod erased {
    pub trait Ser {
        fn to_json(&self) -> serde_json::Value;
    }
    impl<T: serde::Serialize> Ser for T {
        fn to_json(&self) -> serde_json::Value {
            serde_json::to_value(self).unwrap_or(serde_json::Value::Null)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpStream;

    fn test_state(dir: &Path) -> (MobileState, AppState) {
        let db_path = dir.join("v.db");
        let mut conn = crate::db::open_crash_safe_db(&db_path).unwrap();
        let (_, _, device_id) =
            crate::db::bootstrap_local_shop(&mut conn, "ÖRNEK MARKET", "Sahip", "admin@local").unwrap();
        let token_path = dir.join("t.txt");
        (
            MobileState {
                token: Mutex::new(load_or_create_token(&token_path)),
                token_path,
                error: Mutex::new(None),
                enabled: AtomicBool::new(true),
                allow_when_locked: AtomicBool::new(true),
                desktop_unlocked: AtomicBool::new(true),
                ip_failures: Mutex::new(HashMap::new()),
            },
            AppState { conn: Mutex::new(conn), db_path, backup_dir: dir.join("b"), device_id },
        )
    }

    fn serve(port: u16, ms: MobileState, st: AppState) {
        let server = Server::http(("127.0.0.1", port)).unwrap();
        let shared = std::sync::Arc::new((ms, st));
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let s = shared.clone();
                std::thread::spawn(move || handle(&s.0, &s.1, req, || {}));
            }
        });
    }

    fn http(port: u16, method: &str, path: &str, token: &str, body: &str) -> (u16, Value) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(
            s,
            "{method} {path} HTTP/1.1\r\nHost: x\r\nX-Token: {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        let code = out[9..12].parse().unwrap();
        let json = out.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or("");
        (code, serde_json::from_str(json).unwrap_or(Value::Null))
    }

    #[test]
    fn telefon_akisi_bastan_sona() {
        let dir = tempfile::tempdir().unwrap();
        let (ms, st) = test_state(dir.path());
        let tok = ms.token.lock().unwrap().clone();
        let port = 18737;
        serve(port, ms, st);

        assert_eq!(http(port, "GET", "/api/customers", "yanlis", "").0, 401);
        assert_eq!(http(port, "GET", "/api/customers", "", "").0, 401);
        assert_eq!(http(port, "GET", "/", "", "").0, 200);

        let (c, cust) =
            http(port, "POST", "/api/customer", &tok, r#"{"full_name":"Şükrü Çetin","phone":"0555"}"#);
        assert_eq!(c, 200, "{cust}");
        let cid = cust["customer_id"].as_str().unwrap().to_string();

        let body = format!(r#"{{"customer_id":"{cid}","amount_kurus":30000,"note":"ekmek"}}"#);
        let (c, d) = http(port, "POST", "/api/debt", &tok, &body);
        assert_eq!(c, 200, "{d}");
        let body = format!(r#"{{"customer_id":"{cid}","amount_kurus":5000,"method":"kart"}}"#);
        assert_eq!(http(port, "POST", "/api/collection", &tok, &body).0, 200);
        let body = format!(r#"{{"customer_id":"{cid}","amount_kurus":-5}}"#);
        assert_eq!(http(port, "POST", "/api/debt", &tok, &body).0, 400);

        let (_, list) = http(port, "GET", "/api/customers?q=%C5%9F%C3%BCkr%C3%BC", &tok, "");
        assert_eq!(list.as_array().unwrap().len(), 1, "{list}");
        assert_eq!(list[0]["balance_kurus"], 25000);

        let eid = d["id"].as_str().unwrap();
        let body = format!(r#"{{"entry_id":"{eid}","amount_kurus":40000,"note":"düzeltildi"}}"#);
        let (c, e) = http(port, "POST", "/api/edit", &tok, &body);
        assert_eq!(c, 200, "{e}");
        let (_, l) = http(port, "GET", &format!("/api/ledger?customer_id={cid}"), &tok, "");
        assert_eq!(l["customer"]["balance_kurus"], 35000, "{l}");

        let new_id = e["id"].as_str().unwrap();
        let (c, v) = http(port, "POST", "/api/void", &tok, &format!(r#"{{"entry_id":"{new_id}"}}"#));
        assert_eq!(c, 200, "{v}");
        let (_, l) = http(port, "GET", &format!("/api/ledger?customer_id={cid}"), &tok, "");
        assert_eq!(l["customer"]["balance_kurus"], -5000, "{l}");
    }

    /// Elle deneme için çalışır kalan sunucu: cargo test serve_for_manual -- --ignored
    #[test]
    #[ignore]
    fn serve_for_manual() {
        let dir = tempfile::tempdir().unwrap();
        let (ms, st) = test_state(dir.path());
        let tok = ms.token.lock().unwrap().clone();
        std::fs::write(std::env::temp_dir().join("vp_token.txt"), &tok).unwrap();
        serve(18738, ms, st);
        std::thread::sleep(std::time::Duration::from_secs(1800));
    }

    #[test]
    fn yuzde_kodlu_arama_cozulur() {
        assert_eq!(percent_decode("%C5%9F%C3%BCkr%C3%BC+%C3%A7"), "şükrü ç");
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(query_param("x=1&q=ali%20veli", "q").as_deref(), Some("ali veli"));
    }

    #[test]
    fn tailscale_adresi_taninir() {
        assert!(is_tailscale(&"100.101.5.7".parse().unwrap()));
        assert!(!is_tailscale(&"100.200.5.7".parse().unwrap()));
        assert!(!is_tailscale(&"192.168.1.5".parse().unwrap()));
    }

    #[test]
    fn anahtar_dosyada_kalici() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("t.txt");
        let a = load_or_create_token(&p);
        assert_eq!(a.len(), 48);
        assert_eq!(load_or_create_token(&p), a);
    }
}
