# VeresiyePro v1.0 — Bakkal & Market Veresiye Takip Programı

Windows 10 & Windows 11 (64-bit) için çökme-güvenli, yerel-öncelikli (local-first) ve bulut senkronize veresiye takip uygulaması.

## Mimari & Stack
- **Masaüstü & Çekirdek:** Tauri v2 (Rust + gömülü `rusqlite` SQLite 3 `WAL` + `synchronous=FULL`)
- **Arayüz:** React 18 + TypeScript + Tailwind CSS (`tr-TR`, `1.250,50 ₺`, `DD.MM.YYYY`, Açık/Koyu tema)
- **Bulut (Opsiyonel):** Supabase / PostgreSQL + Row-Level Security (`supabase/migrations/001_cloud_veresiye_rls.sql`)

---

## Temiz Windows 10/11 Makine Kurulum Rehberi

### 1. Önkoşullar
1. **Node.js 18+ LTS** (`node -v`)
2. **Rust Toolchain** (`https://rustup.rs` — `cargo --version`)
3. **Visual Studio Build Tools 2022** ("Desktop development with C++" iş yükü)
4. **Python 3.10+** (opsiyonel, yalnızca `tests/verify_core_sqlite.py` çalıştırmak için)
5. *Not: WebView2 Runtime Windows 10/11'de yerleşiktir; NSIS kurulum paketi gerekirse bootstrapper ile otomatik kurar.*

### 2. Geliştirme Modunda Çalıştırma
```powershell
npm install
npm run tauri dev
```
- İlk kurulum varsayılan Admin girişi: **`admin@local`** / **`admin123`** veya 4 haneli Kasa PIN: **`1234`**.

### 3. Tek Komut Windows `.exe` & `.msi` Kurulum Paketi Üretimi
```powershell
.\scripts\build-windows.ps1
```
Çıktılar:
- `src-tauri\target\release\bundle\nsis\VeresiyePro_1.0.0_x64-setup.exe`
- `src-tauri\target\release\bundle\msi\VeresiyePro_1.0.0_x64_en-US.msi`

### 4. Supabase Bulut Senkronizasyonu Kurulumu (Opsiyonel)
1. Supabase SQL Editor'de `supabase/migrations/001_cloud_veresiye_rls.sql` dosyasını çalıştırın.
2. Uygulama üst barındaki **Çevrimdışı** düğmesine tıklayıp `Supabase URL` ve `Anon Key` bilgilerini kaydedin.
3. İnternet yokken yapılan tüm borç/tahsilatlar yerel `outbox_events` kuyruğunda birikir; bağlantı gelince 30 sn içinde otomatik (veya **Şimdi Senkronize Et** ile anında) eşitlenir.

---

## Otomatik Güncelleme (Tek Tıkla) — Tek Seferlik Kurulum

Kurulu program açılışta GitHub Releases'teki `latest.json`'a bakar; yeni sürüm varsa üstte
"Tek Tıkla Güncelle" çubuğu çıkar. Güncellemeden önce otomatik yedek alınır, veriler silinmez.

Güncellemeler için **repo herkese açık (Public) olmalı**; gizli repoda uygulama `latest.json`'u indiremez.

1. İmza anahtarı üretildi; public key `src-tauri/tauri.conf.json` → `plugins.updater.pubkey` alanında.
   Gizli anahtar ve şifresi repoda **yok**, geliştiricinin bilgisayarında saklanır (kaybolursa
   kurulu programlar yeni güncellemeleri kabul etmez; yeniden elle kurulum gerekir).
2. GitHub → Settings → Secrets and variables → Actions altında iki secret olmalı:
   `TAURI_SIGNING_PRIVATE_KEY` (`veresiye.key` dosyasının içeriği) ve
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (`sifre.txt` içeriği).
3. Yeni sürüm yayını: `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` ve `package.json` içindeki
   sürümü yükselt (ör. 1.2.1), commit et; sonra ya `git tag v1.2.1 && git push origin v1.2.1`
   ya da GitHub → Actions → **release-updater** → **Run workflow** → etikete `v1.2.1` yaz.
   İş akışı imzalı kurulum dosyasını + `latest.json`'u Releases'e koyar.

Not: Sürüm 1.2.0 imza anahtarlı ilk sürümdür; bunu bir kez elle kurmak gerekir, sonrası tek tık.
Normal geliştirme derlemesi (`build-windows`) imza anahtarı istemez.

## 1 Dakikalık Otomatik Doğrulama
```powershell
python3 tests/verify_core_sqlite.py   # SQLite WAL/FULL, CP1254, rollback, günlük yedek, os._exit(1) çökme (~0.1 sn)
npm run test:core                     # Rust çekirdek birim testleri
```

## Uçtan Uca Smoke Test Kontrol Listesi (12 Madde)
- [ ] **1. Çökme Güvenliği:** `F2` ile borç yazarken "Kaydet"e basmadan Görev Yöneticisi'nden uygulamayı kapat -> tekrar aç -> üstte amber "Kaydedilmemiş İşlem Taslağı Kurtarıldı" bandından **Kaldığın Yerden Devam Et** ile birebir aynı veriyi geri yükle.
- [ ] **2. Hızlı Kasa Kısayolları:** `F4` (Yeni Müşteri), `Ctrl+K` (Türkçe karakter duyarsız lakap arama: `"kosedeki sukru"` -> `"Köşedeki Şükrü"`), `F2` (Borç), `F3` (Tahsilat), `Esc` (Kapat).
- [ ] **3. Limit & Kara Liste Uyarısı:** Borç limiti `500 ₺` olan müşteriye `600 ₺` borç yazarken modal içinde kırmızı/amber uyarı bandı görünür.
- [ ] **4. Kuruş Yuvarlama:** `0,75 ₺` kalan bakiyede `F3` -> **Kuruş Farkını Sıfırla** bakiyeyi `0,00 ₺` yapar.
- [ ] **5. Immutable Ledger & RBAC:** Kasiyer hesabıyla giriş yap (4 haneli PIN) -> geçmiş kayıtta **İptal Et** görünmez / engellenir; Admin PIN'i ile gir -> neden yazarak **İptal Et** -> bakiye sıfırlanır, eski kayıt silinmeden üstü çizili kalır.
- [ ] **6. Veri Aktarım & Geri Alma:** **Veri Aktar** -> **Örnek Şablon İndir** -> aynı dosyayı yükle -> sütunların otomatik eşleştiğini gör -> aktar -> **Tek Tık Geri Al** ile tüm devir bakiyelerini sıfırla.
- [ ] **7. WhatsApp Hatırlatma:** Müşteri defterinde **WhatsApp Hatırlat** -> `wa.me/905...` Türkçe bakiye mesajıyla açılır.
- [ ] **8. Excel & Yazıcı:** Müşteri defterinde **Excel (.xlsx)** indir; **80mm Fiş**, **58mm Fiş** ve **A4 / PDF** yazdırma önizlemelerini kontrol et.
- [ ] **9. Kasa Raporları:** **Raporlar** -> tarih aralığında Nakit/Kart/Havale dağılımını ve **Tüm Veriyi Dışa Aktar (.json)** çıktısını doğrula.
- [ ] **10. Çevrimdışı Senkronizasyon:** İnterneti kes -> borç ekle -> üst barda `Çevrimdışı · X bekliyor` artar -> interneti aç -> **Şimdi Senkronize Et** -> `Senkronize`.
- [ ] **11. Günlük Yedekleme:** `%APPDATA%\com.operator.veresiyepro\backups\` klasöründe `veresiye_backup_*.db` dosyasının otomatik oluştuğunu doğrula.
- [ ] **12. Sistem Tepsisi:** Uygulamayı simge durumuna küçült -> Windows sistem tepsisindeki **VeresiyePro** ikonuna tek tıkla geri aç.
