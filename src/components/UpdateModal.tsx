import { useState } from "react";
import { CheckCircle2, DownloadCloud, RefreshCw, Sparkles, X } from "lucide-react";
import { checkForAppUpdate, type AvailableUpdateInfo } from "../lib/updater";
import pkg from "../../package.json";

/** Sürüm package.json'dan okunur (tauri.conf.json ve Cargo.toml ile aynı tutulur). */
export const CURRENT_APP_VERSION: string = pkg.version;

const LOCAL_CHANGELOG: Array<{ version: string; date: string; items: string[] }> = [
  {
    version: "v1.9.0",
    date: "31.12.2026",
    items: [
      "Canlı Rapor & Ekstre Önizleme: Müşteri ekstreleri (TR/AR), Kasa Dönem Raporları ve İstatistikler artık uygulama içinde anında görüntülenip tek tıkla PDF veya Excel olarak indirilebiliyor.",
      "Oluşturulan Raporlar Arşivi ve akıllı bildirimler: İndirilen her PDF, Excel ve yedek anında 'Dosyayı Aç' / 'Klasörde Göster' kısayoluyla gelir ve Yedek & Arşiv merkezinde saklanır.",
      "Görsel İstatistikler ve Kasa Grafikleri: Aylık Veresiye vs Tahsilat sütun grafiği ve Nakit / Kart / Havale dağılım grafiği eklendi.",
      "Kritik muhasebe düzeltmesi: İptal edilen veya düzenlenen kayıtların 'Bugünkü Veresiye/Tahsilat' ve Dönem Raporlarında çift sayılması ile gece 00:00-03:00 saat dilimi kayması giderildi.",
      "Tauri yerel indirme düzeltmesi: Yedek İndir (.db), JSON Dışa Aktarım ve CSV şablon artık doğrudan İndirilenler klasörüne sorunsuz kaydedilir.",
      "Filtreli listeden tahsilat alınca defterin kapanması ve istatistiklerin eksik hesaplanması hataları giderildi; düzenlenen borçlardaki ürün kalemleri artık korunur.",
      "Güvenlik ve antivirüs iyileştirmeleri: rundll32 ve gizli cmd.exe çağrıları kaldırıldı, CSP etkinleştirildi, PIN/şifre kaba kuvvet koruması, telefon erişimi aç/kapa ve kilit politikası eklendi.",
      "Ferah sol menü tasarımı ve Ayarlar'dan düzenlenebilir İşletme / Fiş Bilgileri (TR ve AR başlık) eklendi; tüm klavye kısayolları (F2/F5, F3/F6, F4, F8, F9) birebir korundu.",
    ],
  },
  {
    version: "v1.8.5",
    date: "21.12.2026",
    items: [
      "Yeni \"PIN / Şifre\" düğmesi: kilit PIN'ini ve giriş şifresini değiştirebilirsiniz. İlk kurulumdaki 1234 / admin123 duruyorsa düğme sarı yanar.",
      "Giriş ekranındaki \"varsayılan: 1234 / admin123\" yazıları, PIN ve şifre değiştirilince artık görünmez.",
    ],
  },
  {
    version: "v1.8.4",
    date: "21.12.2026",
    items: [
      "Telefondan kullanım: üstteki \"Telefondan Bağlan\" düğmesindeki QR kodu iPhone'la okutun. Telefondan müşteri arayabilir, borç yazabilir, tahsilat alabilir, kayıt düzenleyip silebilir ve yeni müşteri ekleyebilirsiniz.",
      "Tailscale kuruluysa telefon dükkân dışından da bağlanır. Veriler yine yalnızca bu bilgisayarda durur.",
      "Telefondan yapılan kayıtlar bilgisayar ekranına anında düşer.",
    ],
  },
  {
    version: "v1.8.3",
    date: "20.12.2026",
    items: [
      "80mm Fiş tuşu çalışıyor: borcu yazdıktan sonra F8'e basın, fiş önizleme açılmadan doğrudan yazıcıdan çıkar. İlk basışta yazıcıyı bir kez seçersiniz.",
      "F8 defterde seçili satırın fişini basar; ok tuşlarıyla eski bir kaydı seçip onun fişini de alabilirsiniz.",
      "Excel tuşu çalışıyor (F9): dosya İndirilenler > VeresiyePro_Excel klasörüne kaydedilir ve Excel'de açılır.",
    ],
  },
  {
    version: "v1.8.2",
    date: "09.12.2026",
    items: [
      "PDF ekstreye yeni tarih seçeneği: \"Son Tahsilattan Bu Yana\". Müşterinin son ödeme gününden itibaren listeler, PDF'in üstünde son ödemenin tarihi ve tutarı büyük ve renkli yazılır (Türkçe ve Arapça).",
    ],
  },
  {
    version: "v1.8.1",
    date: "07.12.2026",
    items: [
      "WhatsApp Masaüstü Uygulaması ile hatırlatma gönderirken mesaj metni artık kutuya geliyor (adres '&' işaretinde kesiliyordu). Mesaj ayrıca panoya da kopyalanır.",
    ],
  },
  {
    version: "v1.8.0",
    date: "07.12.2026",
    items: [
      "Çok borçlu / uzun geçmişli müşterilerin sayfası anında açılır (veritabanı sorgusu tek sorguya indirildi, liste parça parça yüklenir).",
      "Borç yazıp Enter'a basınca yeni kayıt beklemeden listenin en üstünde görünür.",
      "Arapça WhatsApp hatırlatma mesajı daha kısa ve doğal Suriye lehçesine güncellendi.",
    ],
  },
  {
    version: "v1.7.1",
    date: "06.12.2026",
    items: [
      "Veresiye 5'teki F5 (Borç) ve F6 (Tahsilat) tuşları geri geldi; F2/F3 de çalışmaya devam eder. F5 artık programı yenilemez.",
      "Boş alanda Backspace yine geri tuşu gibi çalışır (pencereyi / defteri kapatır).",
      "Müşteri defteri açılınca imleç doğrudan tutar kutusunda; kutu boşken ↑↓, D, Del, + ve - fareye dokunmadan çalışır.",
    ],
  },
  {
    version: "v1.7.0",
    date: "06.12.2026",
    items: [
      "Borç ve tahsilat kaydetme hızı anlık (0 gecikme) hale getirildi: otomatik yedekleme artık ekranı dondurmadan arka planda çalışır (5-6 sn dönme sorunu tamamen bitti).",
      "Eski Veresiye 5'teki çift Enter alışkanlığı birebir eklendi: Tutar yazıp 1. Enter'a basınca Açıklama'ya geçer, 2. Enter'a basınca anında kaydeder.",
      "Müşteri ve İstatistik PDF'leri artık gerçek .pdf dosyası olarak doğrudan İndirilenler\VeresiyePro_PDFler klasörüne kaydedilir ve klasörde seçili olarak anında açılır.",
    ],
  },
  {
    version: "v1.6.0",
    date: "04.12.2026",
    items: [
      "Ana ekrandaki arama kutusu donma / harf silinmeme hatası tamamen çözüldü (anlık sıfır gecikmeli bellek içi arama).",
      "Arama kutusunda yazı varken ↑/↓ ok tuşları artık metin içinde gezmez, doğrudan müşteri listesinde aşağı/yukarı iner ve Enter ile açar.",
      "Anlık yedek alma (veresiye_son_islem_yedek.db) Windows/Drive dosya kilidine karşı 3 denemeli güvenli kopyalamaya geçirildi ve her yedeğin son güncellenme saati ekranda gösteriliyor.",
      "Müşteri Ekstresi ve İstatistikler ekranlarına tek tıkla 'PDF Klasörü' (Belgeler\VeresiyePro_PDFler) kısayolu eklendi.",
    ],
  },
  {
    version: "v1.5.0",
    date: "04.12.2026",
    items: [
      "İşletme adı ve Arapça PDF başlık desteği geliştirildi.",
      "Aynı .exa yedeği yanlışlıkla tekrar yüklenirse borçların iki katına çıkmasını engelleyen mükerrer kayıt koruması eklendi.",
      "Yedekle / Yükle ekranına 'Yedek Klasörünü Aç' ve 'Google Drive Klasörünü Otomatik Bul' butonları eklendi (Drive'da tek güncel dosya + günlük 1 dosya tutulur, yüzlerce dosya birikmez).",
      "Müşteri PDF ekstresi çok daha sade ve anlaşılır hale getirildi; Tümü / Son 1 Ay / 3 Ay / 5 Ay / 1 Yıl filtreleri düzeltildi ve doğrudan PDF İndir butonu eklendi.",
      "İstatistikler ekranına 'İstatistikleri PDF İndir' özelliği eklendi.",
    ],
  },
  {
    version: "v1.4.0",
    date: "03.12.2026",
    items: [
      "Müşteri sayfasına girince 'Hareketler yükleniyor' yanıp sönme / donma hatası tamamen giderildi.",
      "Program kapatılırken (veya Güvenli Çıkış butonuna basıldığında) veritabanı otomatik diske işlenir (WAL checkpoint) ve anlık yedek alınır — yarım borç bile kaybolmaz.",
      "WhatsApp hatırlatma butonu artık soruyor: WhatsApp Uygulaması mı, yoksa Google Chrome (WhatsApp Web) mi? (Microsoft Edge açılma sorunu çözüldü).",
      "Tüm zamanlar borç ve tahsilat toplamları ana ekrandan gizlenip üst menüdeki özel 'İstatistikler' ekranına taşındı (en çok borç verilen ve en çok tahsilat yapan müşteri sıralamalarıyla).",
    ],
  },
  {
    version: "v1.3.0",
    date: "02.12.2026",
    items: [
      "Tam ekran müşteri borç defteri: Borç (kırmızı) ve Tahsilat (yeşil) yan yana ayrı sütunlarda, belirgin tarih/saat ve tüm zamanlar toplamları.",
      "D tuşu ile seçili borç/tahsilatı düzenleme ('Düzenlendi' etiketiyle) ve Del tuşu ile güvenli silme.",
      "Yeni borç/tahsilat eklendiğinde müşteri listesine anında düşme ve ok tuşlarıyla tüm geçmişte kaydırarak gezme.",
      "Ana ekranda boş arama kutusunda bile ↑/↓ ok tuşlarıyla gezme, satırın herhangi bir yerine tek tıkla açma ve sıralama filtresi (Son İşlem, Borç, A-Z).",
      "Ana sayfada Tüm Zamanlar Toplam Borç ve Tüm Zamanlar Toplam Tahsilat kartları.",
      "Google Kişiler (.csv / .vcf) rehberinden tek tıkla telefon numarası seçici.",
      "Suriye lehçesine uygun nazik Arapça (isimsiz, Batı rakamlı) WhatsApp hatırlatma mesajı.",
      "Tarih aralığı filtreli, Türkçe (LTR) ve Arapça (RTL, 1234 rakamlı) renkli PDF ekstre.",
      "Ayrı 'Yedekle & Geri Yükle (.db)' merkezi ve uygulama içi sürüm notlu Güncelleme Merkezi.",
    ],
  },
  {
    version: "v1.2.0",
    date: "01.12.2026",
    items: [
      "Terkon Veresiye 5 (.exa) yedek dosyalarını doğrudan okuma ve 0 karakter hatasıyla aktarma.",
    ],
  },
  {
    version: "v1.1.0",
    date: "30.11.2026",
    items: [
      "Her işlemden sonra otomatik anlık yedek + Google Drive ayna klasör desteği.",
      "Çevrimiçi tek tıkla güncelleme altyapısı.",
    ],
  },
];

interface UpdateModalProps {
  availableUpdate: AvailableUpdateInfo | null;
  onUpdateFound: (upd: AvailableUpdateInfo | null) => void;
  onClose: () => void;
}

export function UpdateModal({ availableUpdate, onUpdateFound, onClose }: UpdateModalProps) {
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCheck = async () => {
    setChecking(true);
    setError(null);
    setStatusText(null);
    try {
      const upd = await checkForAppUpdate();
      onUpdateFound(upd);
      if (upd) {
        setStatusText(`Yeni sürüm bulundu: v${upd.version}! Değişiklikleri aşağıda inceleyip tek tıkla güncelleyebilirsiniz.`);
      } else {
        setStatusText(`Uygulama şu an en güncel sürümde (v${CURRENT_APP_VERSION}).`);
      }
    } catch (err) {
      setError(`Güncelleme kontrolü yapılamadı: ${String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async () => {
    if (!availableUpdate) return;
    setInstalling(true);
    setError(null);
    try {
      await availableUpdate.install();
    } catch (err) {
      setError(`Güncelleme indirilemedi: ${String(err)}`);
      setInstalling(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white">
              <DownloadCloud className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold">Uygulama Güncellemeleri &amp; Yenilikler</h2>
              <p className="text-xs text-slate-500">
                Kurulu sürüm: <strong>v{CURRENT_APP_VERSION}</strong> · Güncelleme sırasında borç ve müşteri verileriniz asla silinmez.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}
          {statusText && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
              {statusText}
            </div>
          )}

          {/* Incoming Update Card (shown before installing, just like Android updates!) */}
          {availableUpdate ? (
            <div className="rounded-xl border-2 border-blue-500 bg-blue-50/70 p-4 dark:bg-blue-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-5 w-5 text-blue-600" />
                  <h3 className="text-base font-bold text-blue-900 dark:text-blue-100">
                    Yeni Sürüm Hazır: v{availableUpdate.version}
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={installing}
                  onClick={() => void handleInstall()}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow hover:bg-blue-700 disabled:opacity-60"
                >
                  {installing ? "İndiriliyor ve Kuruluyor..." : "Şimdi İndir ve Güncelle"}
                </button>
              </div>
              <div className="mt-3 rounded-lg bg-white p-3 text-xs leading-relaxed text-slate-700 whitespace-pre-wrap dark:bg-slate-900 dark:text-slate-200">
                <div className="mb-1 font-bold text-slate-900 dark:text-white">
                  Bu güncellemede neler değişti?
                </div>
                {availableUpdate.notes}
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                Mevcut Sürüm: <strong>v{CURRENT_APP_VERSION}</strong>
              </div>
              <button
                type="button"
                disabled={checking}
                onClick={() => void handleCheck()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
                {checking ? "Kontrol Ediliyor..." : "Güncellemeleri Kontrol Et"}
              </button>
            </div>
          )}

          {/* Local Changelog History */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
              Sürüm Geçmişi &amp; Yapılan Değişiklikler
            </h3>
            {LOCAL_CHANGELOG.map((rel) => (
              <div
                key={rel.version}
                className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="rounded-md bg-slate-900 px-2 py-0.5 text-xs font-bold text-white dark:bg-white dark:text-slate-900">
                    {rel.version}
                  </span>
                  <span className="text-xs text-slate-400">{rel.date}</span>
                </div>
                <ul className="list-disc space-y-1 pl-4 text-xs text-slate-700 dark:text-slate-300">
                  {rel.items.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
