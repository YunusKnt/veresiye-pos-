//! Terkon / EXA Bilişim "Veresiye 5" yedek dosyası (.exa) okuyucu.
//!
//! Biçim (gerçek bir Veresiye 5 yedeğinden çözüldü):
//!   [u32 başlık_uzunluğu][başlık metni "EXABilişim Yedek Dosyası ... Yedek Tarihi = GG.AA.YYYY ..."]
//!   [u32 toplam_boyut][u32 sayı]
//!   her kayıt: [u32 bayrak][u32 ad_uzunluğu][ad][u32 damga]["EC2\0"][u32 sıkıştırılmış_uzunluk][zlib]
//!              (büyük dosyalar 16 KB'lık parçalar halinde: sonraki parçalar [u32 uzunluk][zlib])
//!   ilk kayıt "FILE:LIST": "yol<TAB>zaman=boyut" satırları; boyut kadar veri okunana dek parça okunur.
//!   İçindeki dosyalar (data.edb, frm1.edb) düz SQLite veritabanlarıdır; metinler Windows-1254'tür.
//!
//! Hiçbir şey diske kalıcı yazılmaz: SQLite'ın dosya istemesi nedeniyle çözülen veritabanları
//! geçici klasöre yazılır ve okuma biter bitmez silinir.

use std::io::Read;
use std::path::PathBuf;

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::error::{AppError, AppResult};

const MARKER: &[u8; 4] = b"EC2\0";

#[derive(Debug, Clone, Serialize)]
pub struct ExaPreview {
    pub firm_name: String,
    pub backup_date: String,
    pub customer_count: usize,
    pub movement_count: i64,
    /// Önizleme / içe aktarma sihirbazının sütun başlıkları.
    pub headers: Vec<String>,
    /// Her satır `headers` ile aynı sırada, Türkçe sayı biçiminde (örn. "1.234,50" yerine "1234,50").
    pub rows: Vec<Vec<String>>,
}

fn u32_at(b: &[u8], o: usize) -> AppResult<u32> {
    b.get(o..o + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .ok_or_else(|| bad("Dosya beklenenden kısa (kesilmiş yedek olabilir)"))
}

fn bad(msg: &str) -> AppError {
    AppError::Validation(format!("EXA yedek dosyası okunamadı: {msg}"))
}

fn inflate_chunk(b: &[u8], o: usize) -> AppResult<(Vec<u8>, usize)> {
    let clen = u32_at(b, o)? as usize;
    let start = o + 4;
    let data = b
        .get(start..start + clen)
        .ok_or_else(|| bad("sıkıştırılmış bölüm kesilmiş"))?;
    let mut out = Vec::new();
    flate2::read::ZlibDecoder::new(data)
        .read_to_end(&mut out)
        .map_err(|e| bad(&format!("sıkıştırma çözülemedi ({e})")))?;
    Ok((out, start + clen))
}

fn win1254(bytes: &[u8]) -> String {
    let (s, _, _) = encoding_rs::WINDOWS_1254.decode(bytes);
    s.into_owned()
}

/// Kapsayıcıyı açar: (dosya_adı, içerik) listesi.
pub fn extract_files(bytes: &[u8]) -> AppResult<(String, Vec<(String, Vec<u8>)>)> {
    let hdr_len = u32_at(bytes, 0)? as usize;
    let header = bytes
        .get(4..4 + hdr_len)
        .ok_or_else(|| bad("başlık okunamadı"))?;
    let header_text = win1254(header);
    if !header_text.contains("EXA") {
        return Err(bad("bu bir EXA Bilişim yedek dosyası değil"));
    }
    let mut pos = 4 + hdr_len + 8; // toplam boyut + sayı

    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut sizes: Vec<(String, usize)> = Vec::new();
    let mut first = true;
    while pos + 8 <= bytes.len() {
        // FILE:LIST kaydında "bayrak" alanı yoktur (sayı alanı onun yerine geçer): ad uzunluğu hemen gelir.
        let mut p = pos;
        let mut name_len = u32_at(bytes, p)? as usize;
        if !first && name_len == 0 {
            p += 4;
            name_len = u32_at(bytes, p)? as usize;
        }
        if name_len == 0 || name_len > 1024 {
            break; // son bilgi/yedek artığı
        }
        p += 4;
        let name = win1254(
            bytes
                .get(p..p + name_len)
                .ok_or_else(|| bad("dosya adı kesilmiş"))?,
        );
        p += name_len + 4; // damga
        if bytes.get(p..p + 4) != Some(&MARKER[..]) {
            return Err(bad("beklenmeyen kayıt biçimi"));
        }
        p += 4;

        if first {
            let (list, next) = inflate_chunk(bytes, p)?;
            for line in win1254(&list).lines() {
                if let Some((path, rest)) = line.split_once('\t') {
                    if let Some((_, size)) = rest.split_once('=') {
                        if let Ok(n) = size.trim().parse::<usize>() {
                            sizes.push((path.to_string(), n));
                        }
                    }
                }
            }
            pos = next;
            first = false;
            continue;
        }

        let want = sizes
            .iter()
            .find(|(path, _)| path.eq_ignore_ascii_case(&name))
            .map(|(_, n)| *n)
            .ok_or_else(|| bad("dosya listesinde bulunamadı"))?;
        let mut content = Vec::with_capacity(want);
        while content.len() < want {
            let (part, next) = inflate_chunk(bytes, p)?;
            if part.is_empty() {
                return Err(bad("boş veri parçası"));
            }
            content.extend_from_slice(&part);
            p = next;
        }
        files.push((name, content));
        pos = p;
    }
    if files.is_empty() {
        return Err(bad("içinde veri dosyası bulunamadı"));
    }
    if files.len() < sizes.len() {
        return Err(bad("yedek eksik veya kesilmiş (dosya listesindeki tüm veriler yok)"));
    }
    Ok((header_text, files))
}

struct TempDb(PathBuf);
impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn open_temp(content: &[u8]) -> AppResult<(TempDb, Connection)> {
    let path = std::env::temp_dir().join(format!("veresiyepro_exa_{}.db", uuid::Uuid::now_v7()));
    std::fs::write(&path, content)?;
    let guard = TempDb(path.clone());
    let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    Ok((guard, conn))
}

fn has_table(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1",
        [name],
        |_| Ok(()),
    )
    .is_ok()
}

fn text_col(row: &rusqlite::Row<'_>, idx: usize) -> String {
    match row.get_ref(idx) {
        Ok(rusqlite::types::ValueRef::Text(b)) | Ok(rusqlite::types::ValueRef::Blob(b)) => {
            win1254(b).trim().to_string()
        }
        Ok(rusqlite::types::ValueRef::Integer(i)) => i.to_string(),
        Ok(rusqlite::types::ValueRef::Real(f)) => f.to_string(),
        _ => String::new(),
    }
}

fn money_col(row: &rusqlite::Row<'_>, idx: usize) -> f64 {
    match row.get_ref(idx) {
        Ok(rusqlite::types::ValueRef::Real(f)) => f,
        Ok(rusqlite::types::ValueRef::Integer(i)) => i as f64,
        Ok(rusqlite::types::ValueRef::Text(b)) => win1254(b).replace(',', ".").parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

/// 189203.5 -> "189203,50"; negatifler "-269,68".
fn tl(v: f64) -> String {
    let kurus = (v * 100.0).round() as i64;
    let sign = if kurus < 0 { "-" } else { "" };
    let k = kurus.abs();
    format!("{sign}{},{:02}", k / 100, k % 100)
}

/// 2026-11-29 -> 29.11.2026
fn date_tr(s: &str) -> String {
    let d = s.get(..10).unwrap_or(s);
    match d.split('-').collect::<Vec<_>>().as_slice() {
        [y, m, day] if y.len() == 4 => format!("{day}.{m}.{y}"),
        _ => s.to_string(),
    }
}

pub fn read_exa(bytes: &[u8]) -> AppResult<ExaPreview> {
    let (header_text, files) = extract_files(bytes)?;
    let backup_date = header_text
        .lines()
        .find_map(|l| l.split_once('=').filter(|(k, _)| k.contains("Tarihi")))
        .map(|(_, v)| v.trim().to_string())
        .unwrap_or_default();

    let mut firm_name = String::new();
    let mut result: Option<ExaPreview> = None;
    for (_, content) in &files {
        let Ok((_guard, conn)) = open_temp(content) else { continue };
        if has_table(&conn, "Firma") && firm_name.is_empty() {
            firm_name = conn
                .query_row("SELECT Unvan FROM Firma LIMIT 1", [], |r| Ok(text_col(r, 0)))
                .unwrap_or_default();
        }
        if !has_table(&conn, "CariKart") {
            continue;
        }
        let movement_count: i64 = if has_table(&conn, "Data") {
            conn.query_row("SELECT COUNT(*) FROM Data", [], |r| r.get(0)).unwrap_or(0)
        } else {
            0
        };
        let mut stmt = conn.prepare(
            "SELECT Unvan, Kod, Gsm, Tel, Adres, CNot, Bakiye, Borc, Alacak, STarih, Hesap
             FROM CariKart ORDER BY ID",
        )?;
        let mut rows_out: Vec<Vec<String>> = Vec::new();
        let mut it = stmt.query([])?;
        while let Some(r) = it.next()? {
            let name = text_col(r, 0);
            let bakiye = money_col(r, 6);
            let active = text_col(r, 10).eq_ignore_ascii_case("Aktif");
            // Pasif ve bakiyesi sıfır olan kartlar gereksiz yük: atla.
            if name.is_empty() || (!active && bakiye.abs() < 0.005) {
                continue;
            }
            let gsm = text_col(r, 2);
            let phone = if gsm.is_empty() { text_col(r, 3) } else { gsm };
            rows_out.push(vec![
                name,
                text_col(r, 1),
                phone,
                text_col(r, 4),
                text_col(r, 5),
                tl(bakiye),
                tl(money_col(r, 7)),
                tl(money_col(r, 8)),
                date_tr(&text_col(r, 9)),
            ]);
        }
        result = Some(ExaPreview {
            firm_name: String::new(),
            backup_date: backup_date.clone(),
            customer_count: rows_out.len(),
            movement_count,
            headers: ["Cari Ünvan", "Kod", "Telefon", "Adres", "Not", "Bakiye", "T.Borç", "T.Alacak", "Son İşlem"]
                .iter()
                .map(|s| s.to_string())
                .collect(),
            rows: rows_out,
        });
    }
    let mut preview = result.ok_or_else(|| bad("müşteri tablosu (CariKart) bulunamadı"))?;
    preview.firm_name = firm_name;
    Ok(preview)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zlib(data: &[u8]) -> Vec<u8> {
        let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(data).unwrap();
        e.finish().unwrap()
    }

    fn chunked(data: &[u8], out: &mut Vec<u8>, chunk: usize) {
        for part in data.chunks(chunk) {
            let z = zlib(part);
            out.extend_from_slice(&(z.len() as u32).to_le_bytes());
            out.extend_from_slice(&z);
        }
    }

    fn sqlite_bytes(sql: &str, rows: &[(&str, &str, &str, &str, f64, f64, f64)]) -> Vec<u8> {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.db");
        let c = Connection::open(&p).unwrap();
        c.execute_batch(sql).unwrap();
        // Gerçek Veresiye 5 dosyaları gibi metinleri Windows-1254 baytları olarak sakla.
        let enc = |t: &str| encoding_rs::WINDOWS_1254.encode(t).0.into_owned();
        for (i, (name, gsm, tel, hesap, borc, alacak, bakiye)) in rows.iter().enumerate() {
            c.execute(
                "INSERT INTO CariKart (ID, Kod, Unvan, Gsm, Tel, Adres, CNot, STarih, Hesap, Borc, Alacak, Bakiye)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '2026-11-29', ?8, ?9, ?10, ?11)",
                rusqlite::params![
                    i as i64 + 1,
                    format!("{:03}", i + 1),
                    enc(name),
                    gsm,
                    tel,
                    enc("Köy"),
                    enc("not"),
                    hesap,
                    borc,
                    alacak,
                    bakiye
                ],
            )
            .unwrap();
        }
        drop(c);
        std::fs::read(&p).unwrap()
    }

    fn entry(out: &mut Vec<u8>, flag: Option<u32>, name: &str, data: &[u8], chunk: usize) {
        if let Some(f) = flag {
            out.extend_from_slice(&f.to_le_bytes());
        }
        out.extend_from_slice(&(name.len() as u32).to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&0x5d7e4f18u32.to_le_bytes());
        out.extend_from_slice(MARKER);
        chunked(data, out, chunk);
    }

    pub fn build_exa() -> Vec<u8> {
        let data_db = sqlite_bytes(
            "CREATE TABLE Firma(ID integer, Unvan char(100)); INSERT INTO Firma VALUES (1,'TEST BAKKAL');",
            &[],
        );
        let frm_db = sqlite_bytes(
            "CREATE TABLE CariKart(ID integer PRIMARY KEY, Kod char(25), Unvan char(100), Gsm char(25), Tel char(25), Adres char(250), CNot text, STarih date, Hesap char(5), Borc Money, Alacak Money, Bakiye Money);
             CREATE TABLE Data(ID integer PRIMARY KEY, Tarih date);
             INSERT INTO Data VALUES (1,'2026-11-29'),(2,'2026-11-29');",
            &[
                ("ALİ VELİ", "05321112233", "", "Aktif", 1000.5, 250.0, 750.5),
                ("PASİF SIFIR", "", "", "Pasif", 10.0, 10.0, 0.0),
                ("ALACAKLI ÖĞÜŞ", "", "0312", "Aktif", 0.0, 269.68, -269.68),
            ],
        );
        let mut list = String::new();
        list.push_str(&format!("c:\\terkon\\veresiye\\data\\data.edb\t1=${}\r\n", data_db.len()).replace('$', ""));
        list.push_str(&format!("c:\\terkon\\veresiye\\data\\frm1.edb\t2={}\r\n", frm_db.len()));

        let header = "------------ EXABilişim Yedek Dosyası ------------\r\nProgram Adı   = Veresiye 5\r\nYedek Tarihi  = 30.11.2026\r\n";
        let mut out = Vec::new();
        out.extend_from_slice(&(header.len() as u32).to_le_bytes());
        out.extend_from_slice(header.as_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&2u32.to_le_bytes());
        entry(&mut out, None, "FILE:LIST", list.as_bytes(), 1 << 20);
        entry(&mut out, Some(0), "c:\\terkon\\veresiye\\data\\data.edb", &data_db, 16384);
        entry(&mut out, Some(0), "c:\\terkon\\veresiye\\data\\frm1.edb", &frm_db, 4096);
        out.extend_from_slice(&[0u8; 8]);
        out
    }

    #[test]
    fn reads_customers_balances_and_skips_zero_passive() {
        let p = read_exa(&build_exa()).expect("read");
        assert_eq!(p.firm_name, "TEST BAKKAL");
        assert_eq!(p.backup_date, "30.11.2026");
        assert_eq!(p.movement_count, 2);
        assert_eq!(p.customer_count, 2);
        assert_eq!(p.rows[0][0], "ALİ VELİ");
        assert_eq!(p.rows[0][2], "05321112233");
        assert_eq!(p.rows[0][5], "750,50");
        assert_eq!(p.rows[0][8], "29.11.2026");
        assert_eq!(p.rows[1][0], "ALACAKLI ÖĞÜŞ");
        assert_eq!(p.rows[1][3], "Köy");
        assert_eq!(p.rows[1][2], "0312");
        assert_eq!(p.rows[1][5], "-269,68");
    }

    #[test]
    fn rejects_non_exa_and_truncated_files() {
        assert!(read_exa(b"hello world, not an exa file").is_err());
        let full = build_exa();
        assert!(read_exa(&full[..full.len() / 2]).is_err());
    }
}
