//! Google Drive yedekleme: OAuth (loopback + PKCE), `drive.file` kapsamı, yükleme/listeleme/indirme.
//! Uygulama yalnızca kendi oluşturduğu dosyaları görür.

use crate::db::now_iso8601;
use crate::error::{AppError, AppResult};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

// Derleme sırasında ortam değişkenlerinden gömülür (GitHub Actions secrets); repoda saklanmaz.
fn cfg(key: &str) -> String {
    match key {
        "client_id" => option_env!("GDRIVE_CLIENT_ID").unwrap_or("").to_string(),
        _ => option_env!("GDRIVE_CLIENT_SECRET").unwrap_or("").to_string(),
    }
}

pub fn configured() -> bool {
    !cfg("client_id").is_empty() && !cfg("client_secret").is_empty()
}
const SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const FOLDER_NAME: &str = "VeresiyePro Yedek";
const KEEP_FILES: usize = 60;

struct PendingAuth {
    listener: TcpListener,
    verifier: String,
    state: String,
    port: u16,
}

static PENDING: Mutex<Option<PendingAuth>> = Mutex::new(None);

fn err<E: std::fmt::Display>(e: E) -> AppError {
    AppError::Validation(format!("Google Drive: {}", e))
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn meta_get(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM app_meta WHERE key = ?1", params![key], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .filter(|v| !v.is_empty())
}

fn meta_set(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES (?1, ?2, ?3)",
        params![key, value, now_iso8601()],
    )?;
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct GDriveStatus {
    pub connected: bool,
    pub email: Option<String>,
    pub last_upload_at: Option<String>,
    pub last_error: Option<String>,
}

pub fn status(conn: &Connection) -> GDriveStatus {
    GDriveStatus {
        connected: meta_get(conn, "gdrive_refresh_token").is_some(),
        email: meta_get(conn, "gdrive_email"),
        last_upload_at: meta_get(conn, "gdrive_last_upload_at"),
        last_error: meta_get(conn, "gdrive_last_error"),
    }
}

pub fn upload_due(conn: &Connection, min_interval_secs: i64) -> bool {
    if meta_get(conn, "gdrive_refresh_token").is_none() {
        return false;
    }
    match meta_get(conn, "gdrive_last_upload_at")
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(&t).ok())
    {
        Some(prev) => {
            chrono::Utc::now().signed_duration_since(prev.with_timezone(&chrono::Utc)).num_seconds()
                >= min_interval_secs
        }
        None => true,
    }
}

pub fn disconnect(conn: &Connection) -> AppResult<()> {
    for k in ["gdrive_refresh_token", "gdrive_email", "gdrive_folder_id", "gdrive_last_error"] {
        meta_set(conn, k, "")?;
    }
    Ok(())
}

/// Dinleyiciyi açar, tarayıcıda açılacak giriş adresini döndürür.
pub fn start_auth() -> AppResult<String> {
    if !configured() {
        return Err(err("bu surumde Google anahtari yok (derleme ayari eksik)"));
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(err)?;
    let port = listener.local_addr().map_err(err)?.port();
    let mut rnd = [0u8; 48];
    rand::thread_rng().fill_bytes(&mut rnd);
    let verifier = URL_SAFE_NO_PAD.encode(rnd);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut st = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut st);
    let state = URL_SAFE_NO_PAD.encode(st);
    let url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&state={}&access_type=offline&prompt=consent",
        enc(&cfg("client_id")),
        enc(&format!("http://127.0.0.1:{}", port)),
        enc(SCOPE),
        challenge,
        state
    );
    *PENDING.lock().map_err(|_| AppError::LockPoisoned)? = Some(PendingAuth { listener, verifier, state, port });
    Ok(url)
}

/// Tarayıcı geri çağrısını bekler (en çok 3 dk), kodu token ile değiştirir. Engelleyici (thread içinde çağır).
pub fn wait_for_code() -> AppResult<(String, String, u16)> {
    let p = PENDING
        .lock()
        .map_err(|_| AppError::LockPoisoned)?
        .take()
        .ok_or_else(|| err("giris baslatilmadi"))?;
    p.listener.set_nonblocking(true).map_err(err)?;
    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_secs(180) {
            return Err(err("giris zaman asimina ugradi"));
        }
        match p.listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let line = req.lines().next().unwrap_or("");
                let path = line.split_whitespace().nth(1).unwrap_or("");
                let query = path.split('?').nth(1).unwrap_or("");
                let mut code = None;
                let mut state = None;
                let mut error = None;
                for kv in query.split('&') {
                    let mut it = kv.splitn(2, '=');
                    let k = it.next().unwrap_or("");
                    let v = it.next().unwrap_or("");
                    match k {
                        "code" => code = Some(v.to_string()),
                        "state" => state = Some(v.to_string()),
                        "error" => error = Some(v.to_string()),
                        _ => {}
                    }
                }
                let ok = code.is_some() && state.as_deref() == Some(p.state.as_str());
                let body = if ok {
                    "<html><head><meta charset='utf-8'></head><body style='font-family:sans-serif;text-align:center;margin-top:80px'><h2>Baglandi &#10003;</h2><p>Bu sekmeyi kapatip VeresiyePro'ya donebilirsiniz.</p></body></html>"
                } else {
                    "<html><head><meta charset='utf-8'></head><body style='font-family:sans-serif;text-align:center;margin-top:80px'><h2>Baglanti basarisiz</h2><p>VeresiyePro'dan tekrar deneyin.</p></body></html>"
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
                if let Some(e) = error {
                    return Err(err(format!("izin verilmedi ({})", e)));
                }
                if !ok {
                    continue;
                }
                return Ok((code.unwrap_or_default(), p.verifier.clone(), p.port));
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return Err(err(e)),
        }
    }
}

#[derive(Deserialize)]
struct TokenResp {
    access_token: Option<String>,
    refresh_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

pub async fn exchange_code(code: &str, verifier: &str, port: u16) -> AppResult<(String, String)> {
    let (cid, csec) = (cfg("client_id"), cfg("client_secret"));
    let redirect = format!("http://127.0.0.1:{}", port);
    let r: TokenResp = reqwest::Client::new()
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", cid.as_str()),
            ("client_secret", csec.as_str()),
            ("code", code),
            ("code_verifier", verifier),
            ("grant_type", "authorization_code"),
            ("redirect_uri", redirect.as_str()),
        ])
        .send()
        .await
        .map_err(err)?
        .json()
        .await
        .map_err(err)?;
    if let Some(e) = r.error {
        return Err(err(format!("{} {}", e, r.error_description.unwrap_or_default())));
    }
    match (r.access_token, r.refresh_token) {
        (Some(a), Some(rt)) => Ok((a, rt)),
        _ => Err(err("token alinamadi")),
    }
}

pub fn save_connection(conn: &Connection, refresh_token: &str, email: Option<&str>) -> AppResult<()> {
    meta_set(conn, "gdrive_refresh_token", refresh_token)?;
    meta_set(conn, "gdrive_email", email.unwrap_or(""))?;
    meta_set(conn, "gdrive_folder_id", "")?;
    meta_set(conn, "gdrive_last_error", "")?;
    Ok(())
}

async fn access_token(refresh: &str) -> AppResult<String> {
    let (cid, csec) = (cfg("client_id"), cfg("client_secret"));
    let r: TokenResp = reqwest::Client::new()
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", cid.as_str()),
            ("client_secret", csec.as_str()),
            ("refresh_token", refresh),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .map_err(err)?
        .json()
        .await
        .map_err(err)?;
    if let Some(e) = r.error {
        return Err(err(format!("{} (yeniden baglanmak gerekebilir)", e)));
    }
    r.access_token.ok_or_else(|| err("erisim anahtari alinamadi"))
}

pub async fn fetch_email(access: &str) -> Option<String> {
    let v: serde_json::Value = reqwest::Client::new()
        .get("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)")
        .bearer_auth(access)
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    v["user"]["emailAddress"].as_str().map(|s| s.to_string())
}

async fn ensure_folder(access: &str, cached: Option<String>) -> AppResult<String> {
    if let Some(id) = cached {
        return Ok(id);
    }
    let c = reqwest::Client::new();
    let q = format!(
        "name='{}' and mimeType='application/vnd.google-apps.folder' and trashed=false",
        FOLDER_NAME
    );
    let v: serde_json::Value = c
        .get(format!("https://www.googleapis.com/drive/v3/files?q={}&fields=files(id)", enc(&q)))
        .bearer_auth(access)
        .send()
        .await
        .map_err(err)?
        .json()
        .await
        .map_err(err)?;
    if let Some(id) = v["files"][0]["id"].as_str() {
        return Ok(id.to_string());
    }
    let v: serde_json::Value = c
        .post("https://www.googleapis.com/drive/v3/files?fields=id")
        .bearer_auth(access)
        .json(&serde_json::json!({"name": FOLDER_NAME, "mimeType": "application/vnd.google-apps.folder"}))
        .send()
        .await
        .map_err(err)?
        .json()
        .await
        .map_err(err)?;
    v["id"]
        .as_str()
        .map(|s| s.to_string())
        .ok_or_else(|| err(format!("klasor olusturulamadi: {}", v)))
}

/// Verilen yedek dosyasını Drive klasörüne yükler, eski dosyaları budar.
pub async fn upload_file(conn_mutex: &Mutex<Connection>, path: &Path) -> AppResult<()> {
    let (refresh, cached) = {
        let conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
        match meta_get(&conn, "gdrive_refresh_token") {
            Some(r) => (r, meta_get(&conn, "gdrive_folder_id")),
            None => return Ok(()),
        }
    };
    let result = async {
        let access = access_token(&refresh).await?;
        let folder = ensure_folder(&access, cached.clone()).await?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| err("gecersiz dosya adi"))?
            .to_string();
        let data = std::fs::read(path)?;
        let boundary = "veresiye_boundary_7f3a";
        let meta = serde_json::json!({"name": name, "parents": [folder]}).to_string();
        let mut body: Vec<u8> = Vec::new();
        body.extend_from_slice(
            format!("--{b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{m}\r\n--{b}\r\nContent-Type: application/octet-stream\r\n\r\n", b = boundary, m = meta)
                .as_bytes(),
        );
        body.extend_from_slice(&data);
        body.extend_from_slice(format!("\r\n--{}--", boundary).as_bytes());
        let resp = reqwest::Client::new()
            .post("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id")
            .bearer_auth(&access)
            .header("Content-Type", format!("multipart/related; boundary={}", boundary))
            .body(body)
            .send()
            .await
            .map_err(err)?;
        if !resp.status().is_success() {
            let t = resp.text().await.unwrap_or_default();
            return Err(err(format!("yukleme basarisiz: {}", t)));
        }
        // Budama: en yeni KEEP_FILES dosya kalsın
        if let Ok(list) = list_in_folder(&access, &folder).await {
            for old in list.into_iter().skip(KEEP_FILES) {
                let _ = reqwest::Client::new()
                    .delete(format!("https://www.googleapis.com/drive/v3/files/{}", old.id))
                    .bearer_auth(&access)
                    .send()
                    .await;
            }
        }
        Ok::<String, AppError>(folder)
    }
    .await;
    let conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
    match result {
        Ok(folder) => {
            meta_set(&conn, "gdrive_folder_id", &folder)?;
            meta_set(&conn, "gdrive_last_upload_at", &now_iso8601())?;
            meta_set(&conn, "gdrive_last_error", "")?;
            Ok(())
        }
        Err(e) => {
            let _ = meta_set(&conn, "gdrive_last_error", &e.to_string());
            Err(e)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveBackup {
    pub id: String,
    pub name: String,
    pub size_bytes: u64,
}

async fn list_in_folder(access: &str, folder: &str) -> AppResult<Vec<DriveBackup>> {
    let q = format!("'{}' in parents and trashed=false", folder);
    let v: serde_json::Value = reqwest::Client::new()
        .get(format!(
            "https://www.googleapis.com/drive/v3/files?q={}&orderBy=name%20desc&pageSize=200&fields=files(id,name,size)",
            enc(&q)
        ))
        .bearer_auth(access)
        .send()
        .await
        .map_err(err)?
        .json()
        .await
        .map_err(err)?;
    let mut out = Vec::new();
    for f in v["files"].as_array().cloned().unwrap_or_default() {
        let name = f["name"].as_str().unwrap_or("").to_string();
        if name.starts_with("veresiye_backup_") && name.ends_with(".db") {
            out.push(DriveBackup {
                id: f["id"].as_str().unwrap_or("").to_string(),
                name,
                size_bytes: f["size"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0),
            });
        }
    }
    Ok(out)
}

pub async fn list_backups(conn_mutex: &Mutex<Connection>) -> AppResult<Vec<DriveBackup>> {
    let (refresh, cached) = {
        let conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
        match meta_get(&conn, "gdrive_refresh_token") {
            Some(r) => (r, meta_get(&conn, "gdrive_folder_id")),
            None => return Ok(Vec::new()),
        }
    };
    let access = access_token(&refresh).await?;
    let folder = ensure_folder(&access, cached).await?;
    list_in_folder(&access, &folder).await
}

/// Drive'daki yedeği `dest_dir` altına indirir ve yolunu döndürür.
pub async fn download_backup(conn_mutex: &Mutex<Connection>, file_id: &str, name: &str, dest_dir: &Path) -> AppResult<PathBuf> {
    let refresh = {
        let conn = conn_mutex.lock().map_err(|_| AppError::LockPoisoned)?;
        meta_get(&conn, "gdrive_refresh_token").ok_or_else(|| err("bagli degil"))?
    };
    let access = access_token(&refresh).await?;
    let resp = reqwest::Client::new()
        .get(format!("https://www.googleapis.com/drive/v3/files/{}?alt=media", enc(file_id)))
        .bearer_auth(&access)
        .send()
        .await
        .map_err(err)?;
    if !resp.status().is_success() {
        return Err(err(format!("indirme basarisiz: {}", resp.status())));
    }
    let bytes = resp.bytes().await.map_err(err)?;
    std::fs::create_dir_all(dest_dir)?;
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '.').collect();
    let dest = dest_dir.join(format!("drive_{}", safe));
    std::fs::write(&dest, &bytes)?;
    Ok(dest)
}
