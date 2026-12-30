use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::{Duration, Utc};
use hmac::Hmac;
use pbkdf2::pbkdf2;
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::db::{new_uuid_v7, now_iso8601};
use crate::error::{AppError, AppResult};
use crate::models::{UserRole, UserSummary};

const PBKDF2_ROUNDS: u32 = 120_000;
const MAX_AUTH_FAILURES_SOFT: u32 = 5;
const MAX_AUTH_FAILURES_HARD: u32 = 10;

fn auth_throttle_map() -> &'static Mutex<HashMap<String, (u32, Option<Instant>)>> {
    static MAP: OnceLock<Mutex<HashMap<String, (u32, Option<Instant>)>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_auth_throttle(key: &str) -> AppResult<()> {
    if let Ok(mut map) = auth_throttle_map().lock() {
        if let Some((_, Some(until))) = map.get(key) {
            let now = Instant::now();
            if now < *until {
                let secs = (*until - now).as_secs().max(1);
                return Err(AppError::Forbidden(format!(
                    "Cok fazla hatali deneme yapildi. Lutfen {} saniye sonra tekrar deneyin.",
                    secs
                )));
            }
            if let Some(entry) = map.get_mut(key) {
                entry.1 = None;
            }
        }
    }
    Ok(())
}

fn record_auth_failure(key: &str) {
    if let Ok(mut map) = auth_throttle_map().lock() {
        let entry = map.entry(key.to_string()).or_insert((0, None));
        entry.0 = entry.0.saturating_add(1);
        if entry.0 >= MAX_AUTH_FAILURES_HARD {
            entry.1 = Some(Instant::now() + std::time::Duration::from_secs(120));
        } else if entry.0 >= MAX_AUTH_FAILURES_SOFT {
            entry.1 = Some(Instant::now() + std::time::Duration::from_secs(30));
        }
    }
}

fn clear_auth_failures(key: &str) {
    if let Ok(mut map) = auth_throttle_map().lock() {
        map.remove(key);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthSessionView {
    pub session_id: String,
    pub user: UserSummary,
    pub offline_mode: bool,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginPasswordInput {
    pub email_or_phone: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnlockPinInput {
    pub user_id: String,
    pub pin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateCashierInput {
    pub admin_user_id: String,
    pub shop_id: String,
    pub full_name: String,
    pub email_or_phone: String,
    pub password: String,
    pub pin: String,
}

pub fn generate_salt_hex() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn hash_secret_pbkdf2(secret: &str, salt_hex: &str) -> String {
    let mut out = [0u8; 32];
    pbkdf2::<Hmac<Sha256>>(secret.as_bytes(), salt_hex.as_bytes(), PBKDF2_ROUNDS, &mut out)
        .expect("HMAC-SHA256 PBKDF2");
    B64.encode(out)
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn get_or_create_local_cipher_key(conn: &Connection) -> AppResult<[u8; 32]> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = 'local_session_key_b64'",
            [],
            |row| row.get(0),
        )
        .optional()?;

    if let Some(b64) = existing {
        let decoded = B64
            .decode(b64)
            .map_err(|e| AppError::Validation(format!("Oturum anahtari bozuk: {}", e)))?;
        if decoded.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&decoded);
            return Ok(key);
        }
    }

    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    let b64 = B64.encode(key);
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('local_session_key_b64', ?1, ?2)",
        params![b64, now_iso8601()],
    )?;
    Ok(key)
}

fn encrypt_token(conn: &Connection, plaintext: &str) -> AppResult<(String, String)> {
    let key_bytes = get_or_create_local_cipher_key(conn)?;
    let cipher = Aes256Gcm::new_from_slice(&key_bytes)
        .map_err(|e| AppError::Validation(format!("Sifreleme baslatilamadi: {}", e)))?;

    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|_| AppError::Validation("Oturum tokeni sifrelenemedi".to_string()))?;

    Ok((B64.encode(ciphertext), B64.encode(nonce_bytes)))
}

pub fn decrypt_token(conn: &Connection, cipher_b64: &str, nonce_b64: &str) -> AppResult<String> {
    let key_bytes = get_or_create_local_cipher_key(conn)?;
    let cipher = Aes256Gcm::new_from_slice(&key_bytes)
        .map_err(|e| AppError::Validation(format!("Sifre cozme baslatilamadi: {}", e)))?;

    let ciphertext = B64
        .decode(cipher_b64)
        .map_err(|e| AppError::Validation(format!("Bozuk oturum verisi: {}", e)))?;
    let nonce_bytes = B64
        .decode(nonce_b64)
        .map_err(|e| AppError::Validation(format!("Bozuk nonce: {}", e)))?;

    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
        .map_err(|_| AppError::Forbidden("Oturum tokeni dogrulanamadi".to_string()))?;

    String::from_utf8(plaintext)
        .map_err(|_| AppError::Validation("Oturum tokeni UTF-8 degil".to_string()))
}

fn create_cached_session(conn: &mut Connection, user: &UserSummary) -> AppResult<AuthSessionView> {
    let session_id = new_uuid_v7();
    let now = Utc::now();
    let expires_at = (now + Duration::days(30)).to_rfc3339();
    let raw_token = format!("offline_tok:{}:{}:{}", user.shop_id, user.id, new_uuid_v7());
    let (enc_b64, nonce_b64) = encrypt_token(conn, &raw_token)?;

    let tx = conn.transaction()?;
    tx.execute("DELETE FROM auth_sessions", [])?;
    tx.execute(
        "INSERT INTO auth_sessions (id, user_id, shop_id, encrypted_token_b64, nonce_b64, expires_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            session_id,
            user.id,
            user.shop_id,
            enc_b64,
            nonce_b64,
            expires_at,
            now.to_rfc3339()
        ],
    )?;
    tx.commit()?;

    Ok(AuthSessionView {
        session_id,
        user: user.clone(),
        offline_mode: true,
        expires_at,
    })
}

pub fn login_with_password(
    conn: &mut Connection,
    input: LoginPasswordInput,
) -> AppResult<AuthSessionView> {
    let contact = input.email_or_phone.trim();
    if contact.is_empty() || input.password.is_empty() {
        return Err(AppError::Validation(
            "E-posta/telefon ve sifre bos olamaz".to_string(),
        ));
    }

    let throttle_key = format!("pw:{}", contact.to_lowercase());
    check_auth_throttle(&throttle_key)?;

    let rec: Option<(UserSummary, String, String)> = conn
        .query_row(
            "SELECT id, shop_id, full_name, email_or_phone, role, password_hash, password_salt
             FROM users
             WHERE LOWER(email_or_phone) = LOWER(?1) AND is_active = 1",
            params![contact],
            |row| {
                Ok((
                    UserSummary {
                        id: row.get(0)?,
                        shop_id: row.get(1)?,
                        full_name: row.get(2)?,
                        email_or_phone: row.get(3)?,
                        role: row.get(4)?,
                    },
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()?;

    let Some((user, stored_hash, salt)) = rec else {
        record_auth_failure(&throttle_key);
        return Err(AppError::Forbidden(
            "E-posta/telefon veya sifre hatali".to_string(),
        ));
    };

    let computed = hash_secret_pbkdf2(&input.password, &salt);
    if !constant_time_eq(&computed, &stored_hash) {
        record_auth_failure(&throttle_key);
        return Err(AppError::Forbidden(
            "E-posta/telefon veya sifre hatali".to_string(),
        ));
    }

    clear_auth_failures(&throttle_key);
    create_cached_session(conn, &user)
}

pub fn unlock_with_pin(conn: &mut Connection, input: UnlockPinInput) -> AppResult<AuthSessionView> {
    let pin = input.pin.trim();
    if pin.len() != 4 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation("PIN tam olarak 4 rakam olmalidir".to_string()));
    }

    let throttle_key = format!("pin:{}", input.user_id);
    check_auth_throttle(&throttle_key)?;

    let rec: Option<(UserSummary, Option<String>, String)> = conn
        .query_row(
            "SELECT id, shop_id, full_name, email_or_phone, role, pin_hash, pin_salt
             FROM users
             WHERE id = ?1 AND is_active = 1",
            params![input.user_id],
            |row| {
                Ok((
                    UserSummary {
                        id: row.get(0)?,
                        shop_id: row.get(1)?,
                        full_name: row.get(2)?,
                        email_or_phone: row.get(3)?,
                        role: row.get(4)?,
                    },
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()?;

    let (user, stored_pin_hash, pin_salt) =
        rec.ok_or_else(|| AppError::NotFound("Kullanici bulunamadi".to_string()))?;

    let stored_hash = stored_pin_hash.ok_or_else(|| {
        AppError::Forbidden("Bu kullanici icin PIN tanimlanmamis".to_string())
    })?;

    let computed = hash_secret_pbkdf2(pin, &pin_salt);
    if !constant_time_eq(&computed, &stored_hash) {
        record_auth_failure(&throttle_key);
        return Err(AppError::Forbidden("4 haneli PIN hatali".to_string()));
    }

    clear_auth_failures(&throttle_key);
    create_cached_session(conn, &user)
}

pub fn restore_cached_session(conn: &Connection) -> AppResult<Option<AuthSessionView>> {
    let rec: Option<(String, UserSummary, String, String, String)> = conn
        .query_row(
            "SELECT s.id, u.id, u.shop_id, u.full_name, u.email_or_phone, u.role,
                    s.encrypted_token_b64, s.nonce_b64, s.expires_at
             FROM auth_sessions s
             INNER JOIN users u ON u.id = s.user_id
             WHERE u.is_active = 1
             ORDER BY s.created_at DESC
             LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    UserSummary {
                        id: row.get(1)?,
                        shop_id: row.get(2)?,
                        full_name: row.get(3)?,
                        email_or_phone: row.get(4)?,
                        role: row.get(5)?,
                    },
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                ))
            },
        )
        .optional()?;

    let Some((session_id, user, enc_b64, nonce_b64, expires_at)) = rec else {
        return Ok(None);
    };

    // Verify encrypted token integrity & expiry
    let _plaintext = decrypt_token(conn, &enc_b64, &nonce_b64)?;
    if let Ok(exp) = chrono::DateTime::parse_from_rfc3339(&expires_at) {
        if exp.with_timezone(&Utc) < Utc::now() {
            return Ok(None);
        }
    }

    Ok(Some(AuthSessionView {
        session_id,
        user,
        offline_mode: true,
        expires_at,
    }))
}

pub fn logout(conn: &mut Connection) -> AppResult<()> {
    conn.execute("DELETE FROM auth_sessions", [])?;
    Ok(())
}

fn pin_record(conn: &Connection, user_id: &str) -> AppResult<(Option<String>, String)> {
    conn.query_row(
        "SELECT pin_hash, pin_salt FROM users WHERE id = ?1 AND is_active = 1",
        params![user_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("Kullanici bulunamadi".to_string()))
}

/// PIN hâlâ ilk kurulumdaki 1234 mü?
pub fn is_default_pin(conn: &Connection, user_id: &str) -> AppResult<bool> {
    let (hash, salt) = pin_record(conn, user_id)?;
    Ok(hash.is_some_and(|h| constant_time_eq(&hash_secret_pbkdf2("1234", &salt), &h)))
}

pub fn change_pin(
    conn: &mut Connection,
    user_id: &str,
    current_pin: &str,
    new_pin: &str,
) -> AppResult<()> {
    let new_pin = new_pin.trim();
    if new_pin.len() != 4 || !new_pin.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation("Yeni PIN tam 4 rakam olmalı".to_string()));
    }
    if new_pin == "1234" {
        return Err(AppError::Validation(
            "1234 herkesin bildiği ilk PIN; başka bir PIN seçin".to_string(),
        ));
    }
    let (hash, salt) = pin_record(conn, user_id)?;
    let ok = hash.is_some_and(|h| {
        constant_time_eq(&hash_secret_pbkdf2(current_pin.trim(), &salt), &h)
    });
    if !ok {
        return Err(AppError::Forbidden("Şu anki PIN hatalı".to_string()));
    }
    let new_salt = generate_salt_hex();
    conn.execute(
        "UPDATE users SET pin_hash = ?1, pin_salt = ?2, updated_at = ?3 WHERE id = ?4",
        params![hash_secret_pbkdf2(new_pin, &new_salt), new_salt, now_iso8601(), user_id],
    )?;
    Ok(())
}

/// Şifre hâlâ ilk kurulumdaki admin123 mü? (Giriş ekranındaki ipucu yalnızca o zaman görünür.)
pub fn any_default_password(conn: &Connection) -> AppResult<bool> {
    let mut stmt =
        conn.prepare("SELECT password_hash, password_salt FROM users WHERE is_active = 1")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for r in rows {
        let (h, s) = r?;
        if constant_time_eq(&hash_secret_pbkdf2("admin123", &s), &h) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn change_password(
    conn: &mut Connection,
    user_id: &str,
    current_password: &str,
    new_password: &str,
) -> AppResult<()> {
    if new_password.chars().count() < 6 {
        return Err(AppError::Validation("Yeni şifre en az 6 karakter olmalı".to_string()));
    }
    if new_password == "admin123" {
        return Err(AppError::Validation(
            "admin123 herkesin bildiği ilk şifre; başka bir şifre seçin".to_string(),
        ));
    }
    let (hash, salt): (String, String) = conn
        .query_row(
            "SELECT password_hash, password_salt FROM users WHERE id = ?1 AND is_active = 1",
            params![user_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Kullanici bulunamadi".to_string()))?;
    if !constant_time_eq(&hash_secret_pbkdf2(current_password, &salt), &hash) {
        return Err(AppError::Forbidden("Şu anki şifre hatalı".to_string()));
    }
    let new_salt = generate_salt_hex();
    conn.execute(
        "UPDATE users SET password_hash = ?1, password_salt = ?2, updated_at = ?3 WHERE id = ?4",
        params![hash_secret_pbkdf2(new_password, &new_salt), new_salt, now_iso8601(), user_id],
    )?;
    Ok(())
}

pub fn create_cashier_user(
    conn: &mut Connection,
    input: CreateCashierInput,
) -> AppResult<UserSummary> {
    let role_str: Option<String> = conn
        .query_row(
            "SELECT role FROM users WHERE id = ?1 AND is_active = 1",
            params![input.admin_user_id],
            |row| row.get(0),
        )
        .optional()?;

    if !matches!(
        role_str.as_deref().and_then(UserRole::from_str),
        Some(UserRole::Admin)
    ) {
        return Err(AppError::Forbidden(
            "Yalnizca Isletme Sahibi (Admin) yeni kasiyer ekleyebilir".to_string(),
        ));
    }

    let full_name = input.full_name.trim();
    let contact = input.email_or_phone.trim();
    let pin = input.pin.trim();

    if full_name.is_empty() || contact.is_empty() || input.password.len() < 4 {
        return Err(AppError::Validation(
            "Ad soyad, e-posta/telefon ve en az 4 karakterli sifre zorunludur".to_string(),
        ));
    }
    if pin.len() != 4 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation("PIN tam 4 rakam olmalidir".to_string()));
    }

    let id = new_uuid_v7();
    let now = now_iso8601();
    let pw_salt = generate_salt_hex();
    let pw_hash = hash_secret_pbkdf2(&input.password, &pw_salt);
    let pin_salt = generate_salt_hex();
    let pin_hash = hash_secret_pbkdf2(pin, &pin_salt);

    conn.execute(
        "INSERT INTO users (id, shop_id, full_name, email_or_phone, role, password_hash, password_salt, pin_hash, pin_salt, is_active, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'kasiyer', ?5, ?6, ?7, ?8, 1, ?9, ?10)",
        params![
            id,
            input.shop_id,
            full_name,
            contact,
            pw_hash,
            pw_salt,
            pin_hash,
            pin_salt,
            now,
            now
        ],
    )?;

    Ok(UserSummary {
        id,
        shop_id: input.shop_id,
        full_name: full_name.to_string(),
        email_or_phone: contact.to_string(),
        role: "kasiyer".to_string(),
    })
}

#[cfg(test)]
mod pin_tests {
    use super::*;

    #[test]
    fn pin_ve_sifre_degisir() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::open_crash_safe_db(&dir.path().join("v.db")).unwrap();
        crate::db::bootstrap_local_shop(&mut conn, "B", "Sahip", "admin@local").unwrap();
        let uid: String = conn.query_row("SELECT id FROM users LIMIT 1", [], |r| r.get(0)).unwrap();

        assert!(is_default_pin(&conn, &uid).unwrap());
        assert!(change_pin(&mut conn, &uid, "0000", "5678").is_err());
        assert!(change_pin(&mut conn, &uid, "1234", "1234").is_err());
        assert!(change_pin(&mut conn, &uid, "1234", "56a8").is_err());
        change_pin(&mut conn, &uid, "1234", "5678").unwrap();
        assert!(!is_default_pin(&conn, &uid).unwrap());
        assert!(unlock_with_pin(&mut conn, UnlockPinInput { user_id: uid.clone(), pin: "1234".into() }).is_err());
        unlock_with_pin(&mut conn, UnlockPinInput { user_id: uid.clone(), pin: "5678".into() }).unwrap();

        assert!(any_default_password(&conn).unwrap());
        assert!(change_password(&mut conn, &uid, "yanlis", "yeniSifre1").is_err());
        assert!(change_password(&mut conn, &uid, "admin123", "kisa").is_err());
        change_password(&mut conn, &uid, "admin123", "yeniSifre1").unwrap();
        assert!(!any_default_password(&conn).unwrap());
        let login = |p: &str, c: &mut Connection| {
            login_with_password(c, LoginPasswordInput { email_or_phone: "admin@local".into(), password: p.into() })
        };
        assert!(login("admin123", &mut conn).is_err());
        login("yeniSifre1", &mut conn).unwrap();
    }
}
