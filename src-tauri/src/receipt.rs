//! Kasa fişi yazdırma (Windows GDI) ve dosyayı varsayılan programla açma.
//!
//! Fiş, Windows'ta kurulu yazıcı sürücüsü üzerinden önizleme / pencere açmadan doğrudan basılır;
//! bu yüzden 80mm, 58mm ve A4 yazıcıların hepsinde çalışır. Genişlik sürücüden okunur.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
pub struct PrinterInfo {
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ReceiptLineKind {
    /// Ortalanmış yazı
    Center,
    /// Solda etiket, sağda değer
    Row,
    /// Kesik çizgi
    Rule,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReceiptLine {
    pub kind: ReceiptLineKind,
    #[serde(default)]
    pub left: String,
    #[serde(default)]
    pub right: String,
    /// Punto (1/72 inç)
    #[serde(default = "default_size")]
    pub size: i32,
    #[serde(default)]
    pub bold: bool,
}

fn default_size() -> i32 {
    10
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::{PrinterInfo, ReceiptLine};

    pub fn list_printers() -> Result<Vec<PrinterInfo>, String> {
        Ok(Vec::new())
    }
    pub fn print(_printer: &str, _title: &str, _lines: &[ReceiptLine]) -> Result<(), String> {
        Err("Fiş yazdırma yalnızca Windows'ta çalışır.".into())
    }
    pub fn open_file(_path: &std::path::Path) -> bool {
        false
    }
    pub fn open_target(_target: &str) -> bool {
        false
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{PrinterInfo, ReceiptLine, ReceiptLineKind};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateDCW, CreateFontW, DeleteDC, DeleteObject, DrawTextW, GetDeviceCaps, SelectObject,
        SetBkMode, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DEFAULT_QUALITY, DT_CALCRECT,
        DT_CENTER, DT_LEFT, DT_NOCLIP, DT_NOPREFIX, DT_RIGHT, DT_SINGLELINE, DT_WORDBREAK, HDC, HORZRES,
        LOGPIXELSX, LOGPIXELSY, OUT_DEFAULT_PRECIS, TRANSPARENT, VERTRES,
    };
    use windows_sys::Win32::Graphics::Printing::{
        EnumPrintersW, GetDefaultPrinterW, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL,
        PRINTER_INFO_4W,
    };
    use windows_sys::Win32::Storage::Xps::{
        AbortDoc, EndDoc, EndPage, StartDocW, StartPage, DOCINFOW,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn from_wide_ptr(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while *p.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
    }

    fn default_printer() -> Option<String> {
        unsafe {
            let mut len = 0u32;
            GetDefaultPrinterW(null_mut(), &mut len);
            if len == 0 {
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            if GetDefaultPrinterW(buf.as_mut_ptr(), &mut len) == 0 {
                return None;
            }
            Some(from_wide_ptr(buf.as_ptr()))
        }
    }

    pub fn list_printers() -> Result<Vec<PrinterInfo>, String> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let default = default_printer();
        unsafe {
            let (mut needed, mut count) = (0u32, 0u32);
            EnumPrintersW(flags, null(), 4, null_mut(), 0, &mut needed, &mut count);
            if needed == 0 {
                return Ok(Vec::new());
            }
            // u64: PRINTER_INFO_4W işaretçi hizası için
            let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
            let ok = EnumPrintersW(
                flags,
                null(),
                4,
                buf.as_mut_ptr().cast(),
                needed,
                &mut needed,
                &mut count,
            );
            if ok == 0 {
                return Err(format!(
                    "Yazıcı listesi okunamadı: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let infos =
                std::slice::from_raw_parts(buf.as_ptr().cast::<PRINTER_INFO_4W>(), count as usize);
            Ok(infos
                .iter()
                .map(|i| from_wide_ptr(i.pPrinterName))
                .filter(|n| !n.is_empty())
                .map(|name| PrinterInfo {
                    is_default: default.as_deref() == Some(name.as_str()),
                    name,
                })
                .collect())
        }
    }

    /// Yazının kaplayacağı (genişlik, yükseklik).
    unsafe fn measure(hdc: HDC, text: &[u16], width: i32, flags: u32) -> (i32, i32) {
        let mut r = RECT { left: 0, top: 0, right: width, bottom: 0 };
        DrawTextW(hdc, text.as_ptr(), -1, &mut r, flags | DT_CALCRECT | DT_NOPREFIX);
        (r.right - r.left, r.bottom - r.top)
    }

    unsafe fn draw(hdc: HDC, text: &[u16], x0: i32, y: i32, x1: i32, h: i32, flags: u32) {
        let mut r = RECT { left: x0, top: y, right: x1, bottom: y + h };
        DrawTextW(hdc, text.as_ptr(), -1, &mut r, flags | DT_NOPREFIX | DT_NOCLIP);
    }

    /// Bir satırı ölçer; `y` verilirse çizer. Satır yüksekliğini döndürür.
    unsafe fn line(hdc: HDC, l: &ReceiptLine, width: i32, dpi_y: i32, y: Option<i32>) -> i32 {
        let weight = if l.bold { 700 } else { 400 };
        let face = wide("Arial");
        let font = CreateFontW(
            -(l.size.clamp(6, 40) * dpi_y / 72),
            0,
            0,
            0,
            weight,
            0,
            0,
            0,
            DEFAULT_CHARSET as _,
            OUT_DEFAULT_PRECIS as _,
            CLIP_DEFAULT_PRECIS as _,
            DEFAULT_QUALITY as _,
            DEFAULT_PITCH as _,
            face.as_ptr(),
        );
        let old = SelectObject(hdc, font);
        let gap = dpi_y / 50;

        let height = match l.kind {
            ReceiptLineKind::Rule => {
                let dash = wide("-");
                let (dw, dh) = measure(hdc, &dash, width, DT_SINGLELINE);
                if let Some(y) = y {
                    let dashes = wide(&"-".repeat((width / dw.max(1)) as usize));
                    draw(hdc, &dashes, 0, y, width, dh, DT_CENTER | DT_SINGLELINE);
                }
                dh
            }
            ReceiptLineKind::Center => {
                let t = wide(&l.left);
                let (_, h) = measure(hdc, &t, width, DT_WORDBREAK);
                if let Some(y) = y {
                    draw(hdc, &t, 0, y, width, h, DT_CENTER | DT_WORDBREAK);
                }
                h + gap
            }
            ReceiptLineKind::Row => {
                let left = wide(&l.left);
                let right = wide(&l.right);
                let (rw, rh) = if l.right.is_empty() {
                    (0, 0)
                } else {
                    measure(hdc, &right, width, DT_SINGLELINE)
                };
                let space = if rw > 0 { dpi_y / 12 } else { 0 };
                let (lw_single, _) = measure(hdc, &left, width, DT_SINGLELINE);
                let left_w = width - rw - space;
                // Etiket değerin yanına sığmıyorsa ve alan çok daralıyorsa değer alt satıra iner.
                if rw > 0 && lw_single > left_w && left_w < width * 2 / 5 {
                    let (_, lh) = measure(hdc, &left, width, DT_WORDBREAK);
                    if let Some(y) = y {
                        draw(hdc, &left, 0, y, width, lh, DT_LEFT | DT_WORDBREAK);
                        draw(hdc, &right, 0, y + lh, width, rh, DT_RIGHT | DT_SINGLELINE);
                    }
                    lh + rh + gap
                } else {
                    let (_, lh) = measure(hdc, &left, left_w, DT_WORDBREAK);
                    if let Some(y) = y {
                        draw(hdc, &left, 0, y, left_w, lh, DT_LEFT | DT_WORDBREAK);
                        if rw > 0 {
                            draw(hdc, &right, 0, y, width, rh, DT_RIGHT | DT_SINGLELINE);
                        }
                    }
                    lh.max(rh) + gap
                }
            }
        };
        SelectObject(hdc, old);
        DeleteObject(font);
        height
    }

    /// Satırları verilen aygıta çizer, gerekirse yeni sayfaya geçer.
    unsafe fn print_pages(hdc: HDC, lines: &[ReceiptLine]) -> Result<(), String> {
        let dpi_x = GetDeviceCaps(hdc, LOGPIXELSX as _);
        let dpi_y = GetDeviceCaps(hdc, LOGPIXELSY as _);
        let page_h = GetDeviceCaps(hdc, VERTRES as _);
        // A4 yazıcıda da fiş genişliğinde (72mm) bas.
        let width = GetDeviceCaps(hdc, HORZRES as _).min(dpi_x * 72 * 10 / 254);
        if width <= 0 || page_h <= 0 || dpi_y <= 0 {
            return Err("Yazıcının kâğıt ölçüsü okunamadı.".into());
        }
        let io = || format!("Yazıcıya gönderilemedi: {}", std::io::Error::last_os_error());

        let mut y = 0;
        if StartPage(hdc) <= 0 {
            return Err(io());
        }
        SetBkMode(hdc, TRANSPARENT as _);
        for l in lines {
            let h = line(hdc, l, width, dpi_y, None);
            if y > 0 && y + h > page_h {
                if EndPage(hdc) <= 0 || StartPage(hdc) <= 0 {
                    return Err(io());
                }
                SetBkMode(hdc, TRANSPARENT as _);
                y = 0;
            }
            line(hdc, l, width, dpi_y, Some(y));
            y += h;
        }
        if EndPage(hdc) <= 0 {
            return Err(io());
        }
        Ok(())
    }

    pub fn print(printer: &str, title: &str, lines: &[ReceiptLine]) -> Result<(), String> {
        print_to(printer, title, lines, None)
    }

    /// `output`: yalnızca testte, çıktıyı yazıcı yerine dosyaya yönlendirir.
    pub(super) fn print_to(
        printer: &str,
        title: &str,
        lines: &[ReceiptLine],
        output: Option<&str>,
    ) -> Result<(), String> {
        let name = wide(printer);
        let title_w = wide(title);
        let output_w = output.map(wide);
        unsafe {
            let hdc = CreateDCW(null(), name.as_ptr(), null(), null());
            if hdc.is_null() {
                return Err(format!("\"{printer}\" yazıcısı açılamadı. Yazıcı kurulu mu?"));
            }
            let info = DOCINFOW {
                cbSize: std::mem::size_of::<DOCINFOW>() as i32,
                lpszDocName: title_w.as_ptr(),
                lpszOutput: output_w.as_ref().map_or(null(), |o| o.as_ptr()),
                lpszDatatype: null(),
                fwType: 0,
            };
            let result = if StartDocW(hdc, &info) <= 0 {
                Err(format!(
                    "Yazdırma başlatılamadı: {}",
                    std::io::Error::last_os_error()
                ))
            } else {
                match print_pages(hdc, lines) {
                    Ok(()) if EndDoc(hdc) > 0 => Ok(()),
                    Ok(()) => Err(format!(
                        "Yazdırma tamamlanamadı: {}",
                        std::io::Error::last_os_error()
                    )),
                    Err(e) => {
                        AbortDoc(hdc);
                        Err(e)
                    }
                }
            };
            DeleteDC(hdc);
            result
        }
    }

    pub fn open_file(path: &std::path::Path) -> bool {
        use std::os::windows::ffi::OsStrExt;
        let file: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let verb = wide("open");
        // 32'den büyük dönüş = başarılı
        unsafe {
            ShellExecuteW(null_mut(), verb.as_ptr(), file.as_ptr(), null(), null(), SW_SHOWNORMAL)
                as isize
                > 32
        }
    }

    /// Opens a validated URI or file target cleanly via ShellExecuteW without invoking cmd.exe or rundll32.
    pub fn open_target(target: &str) -> bool {
        let target_w = wide(target);
        let verb = wide("open");
        unsafe {
            ShellExecuteW(
                null_mut(),
                verb.as_ptr(),
                target_w.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            ) as isize
                > 32
        }
    }
}

pub use platform::{list_printers, open_file, open_target};

pub fn print_receipt(printer: &str, title: &str, lines: &[ReceiptLine]) -> Result<(), String> {
    if printer.trim().is_empty() {
        return Err("Fiş yazıcısı seçilmedi.".into());
    }
    if lines.is_empty() {
        return Err("Fiş boş.".into());
    }
    platform::print(printer, title, lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"[
        {"kind":"center","left":"ÖRNEK MARKET","size":13,"bold":true},
        {"kind":"rule"},
        {"kind":"row","left":"Müşteri","right":"Ahmet Yılmaz"},
        {"kind":"row","left":"BORÇ","right":"300,00 TL","size":14,"bold":true}
    ]"#;

    #[test]
    fn arayuzden_gelen_satirlar_okunur() {
        let lines: Vec<ReceiptLine> = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[1].kind, ReceiptLineKind::Rule);
        assert_eq!(lines[2].size, 10);
        assert!(lines[3].bold);
    }

    #[test]
    fn bos_fis_ve_yazicisiz_istek_reddedilir() {
        let lines: Vec<ReceiptLine> = serde_json::from_str(SAMPLE).unwrap();
        assert!(print_receipt(" ", "Fiş", &lines).is_err());
        assert!(print_receipt("Yazıcı", "Fiş", &[]).is_err());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn olmayan_yazici_hata_verir() {
        let lines: Vec<ReceiptLine> = serde_json::from_str(SAMPLE).unwrap();
        assert!(print_receipt("Boyle Bir Yazici Yok", "Fiş", &lines).is_err());
    }

    /// Windows'un kendi PDF yazıcısı varsa fişi gerçekten basıp dosyanın oluştuğunu doğrular.
    #[cfg(target_os = "windows")]
    #[test]
    fn pdf_yazicisina_fis_basilir() {
        const PDF: &str = "Microsoft Print to PDF";
        if !list_printers().unwrap().iter().any(|p| p.name == PDF) {
            eprintln!("{PDF} kurulu değil, atlandı");
            return;
        }
        let lines: Vec<ReceiptLine> = serde_json::from_str(SAMPLE).unwrap();
        let out = std::env::temp_dir().join(format!("veresiye_fis_{}.pdf", std::process::id()));
        platform::print_to(PDF, "Fiş", &lines, Some(&out.to_string_lossy())).unwrap();
        for _ in 0..50 {
            if std::fs::metadata(&out).map(|m| m.len() > 500).unwrap_or(false) {
                let _ = std::fs::remove_file(&out);
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        panic!("PDF fiş oluşmadı");
    }
}
