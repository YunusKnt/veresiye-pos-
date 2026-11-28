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

    let (user, stored_hash, salt) = rec.ok_or_else(|| {
        AppError::Forbidden("E-posta/telefon veya sifre hatali".to_string())
    })?;

    let computed = hash_secret_pbkdf2(&input.password, &salt);
    if !constant_time_eq(&computed, &stored_hash) {
        return Err(AppError::Forbidden(
            "E-posta/telefon veya sifre hatali".to_string(),
        ));
    }

    create_cached_session(conn, &user)
}

pub fn unlock_with_pin(conn: &mut Connection, input: UnlockPinInput) -> AppResult<AuthSessionView> {
    let pin = input.pin.trim();
    if pin.len() != 4 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation("PIN tam olarak 4 rakam olmalidir".to_string()));
    }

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
        return Err(AppError::Forbidden("4 haneli PIN hatali".to_string()));
    }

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
