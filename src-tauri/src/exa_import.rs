use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::PathBuf;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use flate2::read::ZlibDecoder;
use rusqlite::{params, types::ValueRef, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::db::{new_uuid_v7, now_iso8601};
use crate::error::{AppError, AppResult};
use crate::migration::{DuplicateStrategy, ImportBatchRecord};

/// Windows-1254 (Turkish) high-byte (0x80..=0xFF) Unicode mapping table.
/// Terkon Veresiye 5 (Delphi ANSI) stores raw CP1254 bytes inside SQLite TEXT columns.
const CP1254_HIGH: [char; 128] = [
    '\u{20AC}', '\u{FFFD}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{FFFD}', '\u{FFFD}', '\u{FFFD}',
    '\u{FFFD}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{FFFD}', '\u{FFFD}', '\u{0178}',
    '\u{00A0}', '\u{00A1}', '\u{00A2}', '\u{00A3}', '\u{00A4}', '\u{00A5}', '\u{00A6}', '\u{00A7}',
    '\u{00A8}', '\u{00A9}', '\u{00AA}', '\u{00AB}', '\u{00AC}', '\u{00AD}', '\u{00AE}', '\u{00AF}',
    '\u{00B0}', '\u{00B1}', '\u{00B2}', '\u{00B3}', '\u{00B4}', '\u{00B5}', '\u{00B6}', '\u{00B7}',
    '\u{00B8}', '\u{00B9}', '\u{00BA}', '\u{00BB}', '\u{00BC}', '\u{00BD}', '\u{00BE}', '\u{00BF}',
    '\u{00C0}', '\u{00C1}', '\u{00C2}', '\u{00C3}', '\u{00C4}', '\u{00C5}', '\u{00C6}', '\u{00C7}',
    '\u{00C8}', '\u{00C9}', '\u{00CA}', '\u{00CB}', '\u{00CC}', '\u{00CD}', '\u{00CE}', '\u{00CF}',
    '\u{011E}', '\u{00D1}', '\u{00D2}', '\u{00D3}', '\u{00D4}', '\u{00D5}', '\u{00D6}', '\u{00D7}',
    '\u{00D8}', '\u{00D9}', '\u{00DA}', '\u{00DB}', '\u{00DC}', '\u{0130}', '\u{015E}', '\u{00DF}',
    '\u{00E0}', '\u{00E1}', '\u{00E2}', '\u{00E3}', '\u{00E4}', '\u{00E5}', '\u{00E6}', '\u{00E7}',
    '\u{00E8}', '\u{00E9}', '\u{00EA}', '\u{00EB}', '\u{00EC}', '\u{00ED}', '\u{00EE}', '\u{00EF}',
    '\u{011F}', '\u{00F1}', '\u{00F2}', '\u{00F3}', '\u{00F4}', '\u{00F5}', '\u{00F6}', '\u{00F7}',
    '\u{00F8}', '\u{00F9}', '\u{00FA}', '\u{00FB}', '\u{00FC}', '\u{0131}', '\u{015F}', '\u{00FF}',
];

/// Decodes raw bytes as UTF-8 if valid, otherwise as Windows-1254 (Turkish).
pub fn decode_tr_bytes(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if b < 0x80 {
            out.push(b as char);
        } else {
            out.push(CP1254_HIGH[(b - 0x80) as usize]);
        }
    }
    out
}

fn read_tr_text(row: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<String> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(String::new()),
        ValueRef::Text(b) | ValueRef::Blob(b) => Ok(decode_tr_bytes(b).trim().to_string()),
        ValueRef::Integer(i) => Ok(i.to_string()),
        ValueRef::Real(f) => Ok(f.to_string()),
    }
}

fn read_money_kurus(row: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<i64> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(0),
        ValueRef::Integer(i) => Ok(i * 100),
        ValueRef::Real(f) => Ok((f * 100.0).round() as i64),
        ValueRef::Text(b) => {
            let s = decode_tr_bytes(b).trim().replace(',', ".");
            Ok((s.parse::<f64>().unwrap_or(0.0) * 100.0).round() as i64)
        }
        ValueRef::Blob(_) => Ok(0),
    }
}

struct TempFileGuard {
    path: PathBuf,
}

impl TempFileGuard {
    fn create(prefix: &str, bytes: &[u8]) -> AppResult<Self> {
        let path = std::env::temp_dir().join(format!("{}_{}.edb", prefix, new_uuid_v7()));
        fs::write(&path, bytes)?;
        Ok(Self { path })
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[derive(Debug, Clone)]
pub struct UnpackedExaArchive {
    pub program_name: String,
    pub backup_date: String,
    pub backup_time: String,
    pub data_edb: Option<Vec<u8>>,
    pub frm_edb: Vec<u8>,
}

fn read_u32_le(raw: &[u8], pos: &mut usize) -> AppResult<u32> {
    if *pos + 4 > raw.len() {
        return Err(AppError::Validation(
            "EXA dosyasi eksik veya bozuk (beklenmeyen dosya sonu)".to_string(),
        ));
    }
    let val = u32::from_le_bytes([raw[*pos], raw[*pos + 1], raw[*pos + 2], raw[*pos + 3]]);
    *pos += 4;
    Ok(val)
}

/// Unpacks an EXABilisim / Terkon Veresiye 5 `.exa` backup container.
///
/// Binary layout verified against real production backups:
///   [hdr_len: u32 LE][hdr_text: cp1254]
///   [total_uncompressed: u32 LE][file_count: u32 LE]
///   Repeated entries until name_len == 0:
///     [name_len: u32 LE][name: cp1254][meta: 8 bytes]
///     Repeated zlib chunks until chunk_len == 0:
///       [chunk_len: u32 LE][zlib_stream: chunk_len bytes]
pub fn unpack_exa_bytes(raw: &[u8]) -> AppResult<UnpackedExaArchive> {
    if raw.len() < 32 {
        return Err(AppError::Validation(
            "Gecersiz .exa dosyasi (dosya cok kucuk)".to_string(),
        ));
    }
    let mut pos = 0usize;
    let hdr_len = read_u32_le(raw, &mut pos)? as usize;
    if hdr_len == 0 || hdr_len > 4096 || pos + hdr_len + 8 > raw.len() {
        return Err(AppError::Validation(
            "Gecersiz .exa basligi (EXABilisim/Veresiye 5 yedek formati algilanamadi)".to_string(),
        ));
    }
    let hdr_text = decode_tr_bytes(&raw[pos..pos + hdr_len]);
    pos += hdr_len;

    if !hdr_text.contains("EXA") && !hdr_text.contains("Veresiye") && !hdr_text.contains("Yedek") {
        return Err(AppError::Validation(
            "Bu dosya taninan bir EXABilisim / Terkon Veresiye .exa yedegi degil".to_string(),
        ));
    }

    let mut program_name = "Veresiye 5".to_string();
    let mut backup_date = String::new();
    let mut backup_time = String::new();
    for line in hdr_text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim().to_lowercase();
            let val = v.trim().to_string();
            if key.contains("program") {
                program_name = val;
            } else if key.contains("tarih") {
                backup_date = val;
            } else if key.contains("saat") {
                backup_time = val;
            }
        }
    }

    let _total_uncomp = read_u32_le(raw, &mut pos)?;
    let _file_count = read_u32_le(raw, &mut pos)?;

    let mut data_edb: Option<Vec<u8>> = None;
    let mut frm_edb: Option<Vec<u8>> = None;

    while pos + 4 <= raw.len() {
        let name_len = read_u32_le(raw, &mut pos)? as usize;
        if name_len == 0 {
            break;
        }
        if name_len > 1024 || pos + name_len + 8 > raw.len() {
            return Err(AppError::Validation(
                "EXA arsiv kayit basligi bozuk".to_string(),
            ));
        }
        let entry_name = decode_tr_bytes(&raw[pos..pos + name_len]);
        pos += name_len;
        // Skip 8-byte file metadata (Delphi timestamp / attributes)
        pos += 8;

        let mut decompressed = Vec::new();
        loop {
            let chunk_len = read_u32_le(raw, &mut pos)? as usize;
            if chunk_len == 0 {
                break;
            }
            if pos + chunk_len > raw.len() {
                return Err(AppError::Validation(format!(
                    "EXA sikistirilmis veri blogu eksik ({})",
                    entry_name
                )));
            }
            let slice = &raw[pos..pos + chunk_len];
            pos += chunk_len;

            let mut decoder = ZlibDecoder::new(slice);
            decoder.read_to_end(&mut decompressed).map_err(|e| {
                AppError::Validation(format!(
                    "EXA zlib acma hatasi ({}): {}",
                    entry_name, e
                ))
            })?;
        }

        let lower = entry_name.to_lowercase();
        if lower.ends_with("data.edb") {
            data_edb = Some(decompressed);
        } else if lower.ends_with(".edb") && !lower.ends_with("data.edb") {
            // Primary ledger DB (e.g., frm1.edb, frm2.edb)
            if frm_edb.is_none() || decompressed.len() > frm_edb.as_ref().map_or(0, |v| v.len()) {
                frm_edb = Some(decompressed);
            }
        }
    }

    let frm_bytes = frm_edb.ok_or_else(|| {
        AppError::Validation(
            "EXA dosyasinin icinde musteri veritabani (frm1.edb) bulunamadi".to_string(),
        )
    })?;

    if !frm_bytes.starts_with(b"SQLite format 3\0") {
        return Err(AppError::Validation(
            "EXA icinden cikan frm1.edb gecerli bir SQLite 3 veritabani degil".to_string(),
        ));
    }

    Ok(UnpackedExaArchive {
        program_name,
        backup_date,
        backup_time,
        data_edb,
        frm_edb: frm_bytes,
    })
}

#[derive(Debug, Clone)]
struct LegacyCustomer {
    legacy_id: i64,
    full_name: String,
    phone: String,
    address: String,
    note: String,
    credit_limit_kurus: i64,
    balance_kurus: i64,
    last_tx_date: String,
}

#[derive(Debug, Clone)]
struct LegacyTx {
    legacy_customer_id: i64,
    date_str: String,
    time_str: String,
    tx_type: String,
    description: String,
    borc_kurus: i64,
    alacak_kurus: i64,
}

#[derive(Debug, Clone)]
struct ParsedExaData {
    program_name: String,
    backup_date: String,
    backup_time: String,
    shop_name: String,
    customers: Vec<LegacyCustomer>,
    transactions: Vec<LegacyTx>,
    skipped_ghost_customers: usize,
    skipped_orphan_or_zero_tx: usize,
}

fn parse_exa_full(file_base64: &str) -> AppResult<ParsedExaData> {
    let raw = BASE64
        .decode(file_base64.trim())
        .map_err(|e| AppError::Validation(format!("EXA base64 cozumleme hatasi: {}", e)))?;

    let archive = unpack_exa_bytes(&raw)?;

    // Optional: read shop name from data.edb -> Firma
    let mut shop_name = String::new();
    if let Some(ref data_bytes) = archive.data_edb {
        if data_bytes.starts_with(b"SQLite format 3\0") {
            if let Ok(guard) = TempFileGuard::create("exa_data", data_bytes) {
                if let Ok(dconn) =
                    Connection::open_with_flags(&guard.path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                {
                    if let Ok(Some(name)) = dconn
                        .query_row("SELECT Unvan FROM Firma LIMIT 1", [], |r| read_tr_text(r, 0))
                        .optional()
                    {
                        shop_name = name;
                    }
                }
            }
        }
    }

    let frm_guard = TempFileGuard::create("exa_frm", &archive.frm_edb)?;
    let fconn = Connection::open_with_flags(&frm_guard.path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| AppError::Validation(format!("EXA SQLite acilamadi: {}", e)))?;

    let mut customers = Vec::new();
    let mut valid_ids = std::collections::HashSet::new();
    let mut skipped_ghost_customers = 0usize;

    {
        let mut stmt = fconn.prepare(
            "SELECT ID, Unvan, Gsm, Tel, Adres, il, ilce, CNot, CLimit, Bakiye, STarih, Kod
             FROM CariKart
             ORDER BY ID ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let id: i64 = r.get(0)?;
            let unvan = read_tr_text(r, 1)?;
            let gsm = read_tr_text(r, 2)?;
            let tel = read_tr_text(r, 3)?;
            let adres = read_tr_text(r, 4)?;
            let il = read_tr_text(r, 5)?;
            let ilce = read_tr_text(r, 6)?;
            let cnot = read_tr_text(r, 7)?;
            let climit = read_money_kurus(r, 8)?.max(0);
            let bakiye = read_money_kurus(r, 9)?;
            let starih = read_tr_text(r, 10)?;
            let kod = read_tr_text(r, 11)?;
            Ok((id, unvan, gsm, tel, adres, il, ilce, cnot, climit, bakiye, starih, kod))
        })?;

        for row in rows {
            let (id, unvan, gsm, tel, adres, il, ilce, cnot, climit, bakiye, starih, kod) = row?;
            if unvan.is_empty() {
                skipped_ghost_customers += 1;
                continue;
            }
            let phone = if !gsm.is_empty() { gsm } else { tel };
            let mut addr_parts = Vec::new();
            if !adres.is_empty() {
                addr_parts.push(adres);
            }
            if !ilce.is_empty() {
                addr_parts.push(ilce);
            }
            if !il.is_empty() {
                addr_parts.push(il);
            }
            let address = addr_parts.join(" / ");
            let note = match (cnot.is_empty(), kod.is_empty()) {
                (false, false) => format!("{} (Eski Kod: {})", cnot, kod),
                (false, true) => cnot,
                (true, false) => format!("Eski Kod: {}", kod),
                (true, true) => String::new(),
            };
            valid_ids.insert(id);
            customers.push(LegacyCustomer {
                legacy_id: id,
                full_name: unvan,
                phone,
                address,
                note,
                credit_limit_kurus: climit,
                balance_kurus: bakiye,
                last_tx_date: starih,
            });
        }
    }

    let mut transactions = Vec::new();
    let mut skipped_orphan_or_zero_tx = 0usize;

    {
        let mut stmt = fconn.prepare(
            "SELECT CariKartID, Tarih, Saat, Tur, Aciklama, Borc, Alacak
             FROM Data
             ORDER BY ID ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let cid: i64 = r.get::<_, Option<i64>>(0)?.unwrap_or(0);
            let tarih = read_tr_text(r, 1)?;
            let saat = read_tr_text(r, 2)?;
            let tur = read_tr_text(r, 3)?;
            let aciklama = read_tr_text(r, 4)?;
            let borc = read_money_kurus(r, 5)?;
            let alacak = read_money_kurus(r, 6)?;
            Ok((cid, tarih, saat, tur, aciklama, borc, alacak))
        })?;

        for row in rows {
            let (cid, tarih, saat, tur, aciklama, borc, alacak) = row?;
            if !valid_ids.contains(&cid) || (borc == 0 && alacak == 0) {
                skipped_orphan_or_zero_tx += 1;
                continue;
            }
            transactions.push(LegacyTx {
                legacy_customer_id: cid,
                date_str: tarih,
                time_str: saat,
                tx_type: tur,
                description: aciklama,
                borc_kurus: borc,
                alacak_kurus: alacak,
            });
        }
    }

    Ok(ParsedExaData {
        program_name: archive.program_name,
        backup_date: archive.backup_date,
        backup_time: archive.backup_time,
        shop_name,
        customers,
        transactions,
        skipped_ghost_customers,
        skipped_orphan_or_zero_tx,
    })
}

fn format_legacy_timestamp(date_str: &str, time_str: &str, fallback_iso: &str) -> String {
    let d = date_str.trim();
    let t = time_str.trim();
    if d.len() == 10 && d.as_bytes()[4] == b'-' && d.as_bytes()[7] == b'-' {
        let year_ok = d[0..4]
            .parse::<i32>()
            .ok()
            .map(|y| {
                let max_year = chrono::Datelike::year(&chrono::Utc::now()) + 1;
                (1990..=max_year).contains(&y)
            })
            .unwrap_or(false);
        if year_ok {
            let time_part = if t.len() == 8 && t.as_bytes()[2] == b':' {
                t
            } else {
                "12:00:00"
            };
            return format!("{}T{}+03:00", d, time_part);
        }
    }
    fallback_iso.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExaPreviewCustomer {
    pub full_name: String,
    pub phone: String,
    pub balance_kurus: i64,
    pub tx_count: usize,
    pub last_tx_date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExaPreviewResult {
    pub filename: String,
    pub program_name: String,
    pub shop_name: String,
    pub backup_date: String,
    pub backup_time: String,
    pub customer_count: usize,
    pub debtor_count: usize,
    pub transaction_count: usize,
    pub total_receivable_kurus: i64,
    pub skipped_ghost_customers: usize,
    pub skipped_orphan_or_zero_tx: usize,
    pub date_min: String,
    pub date_max: String,
    pub sample_customers: Vec<ExaPreviewCustomer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExaImportMode {
    FullHistory,
    BalancesOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportExaInput {
    pub shop_id: String,
    pub filename: String,
    pub file_base64: String,
    pub import_mode: ExaImportMode,
    pub duplicate_strategy: DuplicateStrategy,
    pub actor_user_id: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExaImportResult {
    pub batch: ImportBatchRecord,
    pub shop_name_detected: String,
    pub created_customers: usize,
    pub merged_customers: usize,
    pub skipped_customers: usize,
    pub ledger_entries_created: usize,
    pub total_receivable_kurus: i64,
}

/// Decodes and previews an EXABilisim `.exa` backup file without mutating the database.
pub fn preview_exa_backup(filename: &str, file_base64: &str) -> AppResult<ExaPreviewResult> {
    let parsed = parse_exa_full(file_base64)?;

    let mut tx_counts: HashMap<i64, usize> = HashMap::new();
    let mut date_min = String::new();
    let mut date_max = String::new();
    for tx in &parsed.transactions {
        *tx_counts.entry(tx.legacy_customer_id).or_insert(0) += 1;
        if tx.date_str.len() == 10 {
            if date_min.is_empty() || tx.date_str < date_min {
                date_min = tx.date_str.clone();
            }
            if tx.date_str > date_max {
                date_max = tx.date_str.clone();
            }
        }
    }

    let debtor_count = parsed.customers.iter().filter(|c| c.balance_kurus > 0).count();
    let total_receivable_kurus: i64 = parsed.customers.iter().map(|c| c.balance_kurus).sum();

    let mut sample_customers: Vec<ExaPreviewCustomer> = parsed
        .customers
        .iter()
        .map(|c| ExaPreviewCustomer {
            full_name: c.full_name.clone(),
            phone: c.phone.clone(),
            balance_kurus: c.balance_kurus,
            tx_count: *tx_counts.get(&c.legacy_id).unwrap_or(&0),
            last_tx_date: c.last_tx_date.clone(),
        })
        .collect();
    // Show highest-debt customers first in preview
    sample_customers.sort_by(|a, b| b.balance_kurus.cmp(&a.balance_kurus));
    sample_customers.truncate(100);

    Ok(ExaPreviewResult {
        filename: filename.to_string(),
        program_name: parsed.program_name,
        shop_name: parsed.shop_name,
        backup_date: parsed.backup_date,
        backup_time: parsed.backup_time,
        customer_count: parsed.customers.len(),
        debtor_count,
        transaction_count: parsed.transactions.len(),
        total_receivable_kurus,
        skipped_ghost_customers: parsed.skipped_ghost_customers,
        skipped_orphan_or_zero_tx: parsed.skipped_orphan_or_zero_tx,
        date_min,
        date_max,
        sample_customers,
    })
}

/// Atomically imports an EXABilisim `.exa` backup into VeresiyePro's immutable SQLite ledger.
/// Groups all inserted ledger entries under an `import_batch_id` so 1-click rollback works seamlessly.
pub fn import_exa_backup(conn: &mut Connection, input: ImportExaInput) -> AppResult<ExaImportResult> {
    let parsed = parse_exa_full(&input.file_base64)?;
    if parsed.customers.is_empty() {
        return Err(AppError::Validation(
            "EXA yedeginde aktarilacak musteri bulunamadi".to_string(),
        ));
    }

    let batch_id = new_uuid_v7();
    let now = now_iso8601();
    let tx = conn.transaction()?;

    // Update generic default shop name to legacy shop name when importing on a fresh install
    if !parsed.shop_name.is_empty() {
        let _ = tx.execute(
            "UPDATE shops SET name = ?1, updated_at = ?2 WHERE id = ?3 AND name IN ('VeresiyePro Market', 'Varsayilan Market', 'Varsayılan Market')",
            params![parsed.shop_name, now, input.shop_id],
        );
    }

    let row_count_estimate = match input.import_mode {
        ExaImportMode::FullHistory => parsed.transactions.len() as i64,
        ExaImportMode::BalancesOnly => parsed.customers.len() as i64,
    };

    tx.execute(
        "INSERT INTO import_batches (id, shop_id, source_filename, row_count, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            batch_id,
            input.shop_id,
            input.filename.trim(),
            row_count_estimate,
            input.actor_user_id,
            now
        ],
    )?;

    let mut legacy_to_new_id: HashMap<i64, String> = HashMap::new();
    let mut created_customers = 0usize;
    let mut merged_customers = 0usize;
    let mut skipped_customers = 0usize;
    let mut ledger_entries_created = 0usize;

    for cust in &parsed.customers {
        let existing_id: Option<String> = if !cust.phone.is_empty() {
            tx.query_row(
                "SELECT id FROM customers WHERE shop_id = ?1 AND (phone = ?2 OR LOWER(full_name) = LOWER(?3)) LIMIT 1",
                params![input.shop_id, cust.phone, cust.full_name],
                |r| r.get(0),
            )
            .optional()?
        } else {
            tx.query_row(
                "SELECT id FROM customers WHERE shop_id = ?1 AND LOWER(full_name) = LOWER(?2) LIMIT 1",
                params![input.shop_id, cust.full_name],
                |r| r.get(0),
            )
            .optional()?
        };

        let target_cid = match (existing_id, &input.duplicate_strategy) {
            (Some(_), DuplicateStrategy::Skip) => {
                skipped_customers += 1;
                continue;
            }
            (Some(cid), DuplicateStrategy::Merge) => {
                merged_customers += 1;
                cid
            }
            _ => {
                let cid = new_uuid_v7();
                tx.execute(
                    "INSERT INTO customers (id, shop_id, full_name, nickname, phone, address, note, credit_limit_kurus, due_days, status, created_by, created_at, updated_at)
                     VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, ?7, 30, 'aktif', ?8, ?9, ?10)",
                    params![
                        cid,
                        input.shop_id,
                        cust.full_name,
                        cust.phone,
                        cust.address,
                        cust.note,
                        cust.credit_limit_kurus,
                        input.actor_user_id,
                        now,
                        now
                    ],
                )?;
                tx.execute(
                    "INSERT INTO outbox_events (id, shop_id, entity_type, entity_id, operation, payload_json, sync_status, retry_count, created_at)
                     VALUES (?1, ?2, 'customer', ?3, 'upsert', ?4, 'pending', 0, ?5)",
                    params![
                        new_uuid_v7(),
                        input.shop_id,
                        cid,
                        json!({
                            "id": cid,
                            "shop_id": input.shop_id,
                            "full_name": cust.full_name,
                            "phone": cust.phone,
                            "address": cust.address,
                            "note": cust.note,
                            "credit_limit_kurus": cust.credit_limit_kurus,
                            "status": "aktif"
                        })
                        .to_string(),
                        now
                    ],
                )?;
                created_customers += 1;
                cid
            }
        };

        legacy_to_new_id.insert(cust.legacy_id, target_cid.clone());

        if matches!(input.import_mode, ExaImportMode::BalancesOnly) && cust.balance_kurus != 0 {
            let entry_id = new_uuid_v7();
            let entry_note = format!("Veresiye 5 Devir Bakiyesi ({})", input.filename);
            tx.execute(
                "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
                 VALUES (?1, ?2, ?3, 'devir', ?4, NULL, ?5, NULL, ?6, ?7, ?8, ?9)",
                params![
                    entry_id,
                    input.shop_id,
                    target_cid,
                    cust.balance_kurus,
                    entry_note,
                    batch_id,
                    input.actor_user_id,
                    input.device_id,
                    now
                ],
            )?;
            ledger_entries_created += 1;
        }
    }

    if matches!(input.import_mode, ExaImportMode::FullHistory) {
        let mut dup_check_stmt = tx.prepare_cached(
            "SELECT 1 FROM ledger_entries le
             WHERE le.customer_id = ?1 AND le.created_at = ?2 AND le.signed_amount_kurus = ?3
               AND NOT EXISTS(SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = le.id)
             LIMIT 1",
        )?;
        let mut insert_stmt = tx.prepare_cached(
            "INSERT INTO ledger_entries (id, shop_id, customer_id, entry_type, signed_amount_kurus, payment_method, note, reverses_entry_id, import_batch_id, created_by, device_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?10, ?11)",
        )?;

        for ltx in &parsed.transactions {
            let Some(customer_id) = legacy_to_new_id.get(&ltx.legacy_customer_id) else {
                continue;
            };
            let created_at = format_legacy_timestamp(&ltx.date_str, &ltx.time_str, &now);
            let note = if ltx.description.is_empty() {
                if ltx.tx_type.is_empty() {
                    "Veresiye 5 Aktarim".to_string()
                } else {
                    ltx.tx_type.clone()
                }
            } else if ltx.tx_type.is_empty() {
                ltx.description.clone()
            } else {
                format!("{} — {}", ltx.tx_type, ltx.description)
            };

            if ltx.borc_kurus > 0 {
                let exists: Option<i64> = dup_check_stmt
                    .query_row(params![customer_id, created_at, ltx.borc_kurus], |r| r.get(0))
                    .optional()?;
                if exists.is_none() {
                let entry_id = new_uuid_v7();
                insert_stmt.execute(params![
                    entry_id,
                    input.shop_id,
                    customer_id,
                    "borc",
                    ltx.borc_kurus,
                    Option::<&str>::None,
                    note,
                    batch_id,
                    input.actor_user_id,
                    input.device_id,
                    created_at
                ])?;
                ledger_entries_created += 1;
                }
            }
            if ltx.alacak_kurus > 0 {
                let exists: Option<i64> = dup_check_stmt
                    .query_row(params![customer_id, created_at, -ltx.alacak_kurus], |r| r.get(0))
                    .optional()?;
                if exists.is_none() {
                let entry_id = new_uuid_v7();
                insert_stmt.execute(params![
                    entry_id,
                    input.shop_id,
                    customer_id,
                    "tahsilat",
                    -ltx.alacak_kurus,
                    Some("nakit"),
                    note,
                    batch_id,
                    input.actor_user_id,
                    input.device_id,
                    created_at
                ])?;
                ledger_entries_created += 1;
                }
            }
        }
    }

    tx.execute(
        "INSERT INTO outbox_events (id, shop_id, entity_type, entity_id, operation, payload_json, sync_status, retry_count, created_at)
         VALUES (?1, ?2, 'import_batch', ?3, 'append', ?4, 'pending', 0, ?5)",
        params![
            new_uuid_v7(),
            input.shop_id,
            batch_id,
            json!({
                "batch_id": batch_id,
                "source_filename": input.filename,
                "created_customers": created_customers,
                "ledger_entries_created": ledger_entries_created
            })
            .to_string(),
            now
        ],
    )?;

    tx.commit()?;

    let total_receivable_kurus: i64 = parsed.customers.iter().map(|c| c.balance_kurus).sum();

    Ok(ExaImportResult {
        batch: ImportBatchRecord {
            id: batch_id,
            shop_id: input.shop_id,
            source_filename: input.filename,
            row_count: ledger_entries_created as i64,
            rolled_back_at: None,
            created_by: input.actor_user_id,
            created_at: now,
        },
        shop_name_detected: parsed.shop_name,
        created_customers,
        merged_customers,
        skipped_customers,
        ledger_entries_created,
        total_receivable_kurus,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cp1254_turkish_characters_decode_cleanly() {
        // "ALİ MEMAİ - ŞĞÜÖÇığüşöç" in Windows-1254
        let raw: &[u8] = &[
            b'A', b'L', 0xDD, b' ', b'M', b'E', b'M', b'A', 0xDD, b' ', 0xDE, 0xD0, 0xDC, 0xD6,
            0xC7, 0xFD, 0xF0, 0xFC, 0xFE, 0xF6, 0xE7,
        ];
        assert_eq!(decode_tr_bytes(raw), "ALİ MEMAİ ŞĞÜÖÇığüşöç");
    }
}
