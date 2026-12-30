import * as XLSX from "xlsx";
import { api } from "./api";
import { formatDateTR, formatKurusToTL } from "./format";
import type {
  CustomerBalance,
  DashboardSummary,
  LedgerEntryRecord,
  PeriodReport,
} from "../types/domain";

function timestampSuffix(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function safeSlug(input: string): string {
  return input.replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ]+/g, "_").replace(/^_+|_+$/g, "") || "VeresiyePro";
}

/**
 * Saves a sample UTF-8 BOM semicolon-delimited CSV template directly to Downloads
 * (works reliably inside Tauri WebView2).
 */
export async function downloadSampleImportTemplate(): Promise<string> {
  const lines = [
    "Adı Soyadı;Lakap;Telefon;Adres;Bakiye;Not",
    "Ahmet Yılmaz;Köşedeki Ahmet Abi;05321112233;Güneş Apt. 3. Kat;1.250,50;Ay başı öder",
    "Ayşe Demir;;05334445566;Çınar Sok. No:4;420,00;Ekmek ve süt",
    "Mehmet Çetin;Berber Mehmet;05427778899;Meydan Cd.;85,25;",
  ];
  const bom = "\uFEFF";
  return api.saveTextDownload(
    "VeresiyePro_Sablonlar",
    "veresiye_ornek_sablon.csv",
    bom + lines.join("\r\n")
  );
}

/**
 * Müşterinin hesap ekstresini .xlsx olarak İndirilenler\VeresiyePro_Excel klasörüne
 * kaydeder, rapor arşivine ekler ve isteğe göre Excel'de açar.
 */
export async function exportCustomerStatementXlsx(
  shopName: string,
  customer: CustomerBalance,
  entries: LedgerEntryRecord[],
  openImmediately = true
): Promise<string> {
  const rows = entries.map((e) => ({
    Tarih: formatDateTR(e.created_at),
    "İşlem Türü": e.entry_type.toUpperCase(),
    "Ödeme Yöntemi": e.payment_method ? e.payment_method.toUpperCase() : "-",
    Açıklama: e.note || "-",
    "Tutar (₺)": Number((e.signed_amount_kurus / 100).toFixed(2)),
    "İşlemi Yapan": e.created_by_name,
    Durum: e.is_voided ? "İPTAL EDİLDİ" : "GEÇERLİ",
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.sheet_add_aoa(
    ws,
    [
      [
        `${shopName} — Hesap Ekstresi`,
        `Müşteri: ${customer.full_name}`,
        `Güncel Bakiye: ${formatKurusToTL(customer.balance_kurus)}`,
      ],
    ],
    { origin: `A${rows.length + 3}` }
  );
  XLSX.utils.book_append_sheet(wb, ws, "Hesap Ekstresi");

  const base64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;
  return api.saveExcelAndOpen(
    `Ekstre_${safeSlug(customer.full_name)}_${timestampSuffix()}.xlsx`,
    base64,
    {
      openImmediately,
      archiveType: "customer_excel",
      archiveTitle: `Excel Ekstre — ${customer.full_name}`,
    }
  );
}

/**
 * Dönem kasa, tahsilat ve cari raporunu çok sekmeli .xlsx dosyası olarak kaydeder.
 */
export async function exportPeriodReportXlsx(
  shopName: string,
  report: PeriodReport,
  openImmediately = false
): Promise<string> {
  const wb = XLSX.utils.book_new();

  const summaryRows = [
    { Kalem: "İşletme", Değer: shopName },
    { Kalem: "Dönem", Değer: `${report.start_date} — ${report.end_date}` },
    { Kalem: "Dönem Veresiye (₺)", Değer: Number((report.total_debt_kurus / 100).toFixed(2)) },
    { Kalem: "Toplam Tahsilat (₺)", Değer: Number((report.total_collection_kurus / 100).toFixed(2)) },
    { Kalem: "Nakit Tahsilat (₺)", Değer: Number((report.cash_collection_kurus / 100).toFixed(2)) },
    { Kalem: "Kredi Kartı Tahsilat (₺)", Değer: Number((report.card_collection_kurus / 100).toFixed(2)) },
    { Kalem: "Havale / EFT Tahsilat (₺)", Değer: Number((report.transfer_collection_kurus / 100).toFixed(2)) },
    { Kalem: "Net Değişim (₺)", Değer: Number((report.net_change_kurus / 100).toFixed(2)) },
    { Kalem: "Tahsilat Oranı (%)", Değer: report.collection_rate_pct },
    { Kalem: "Geçerli İşlem Sayısı", Değer: report.entry_count },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), "Dönem Özeti");

  if (report.monthly_trend.length > 0) {
    const trendRows = report.monthly_trend.map((t) => ({
      Ay: t.month_key,
      "Veresiye (₺)": Number((t.debt_kurus / 100).toFixed(2)),
      "Tahsilat (₺)": Number((t.collection_kurus / 100).toFixed(2)),
      "Net Fark (₺)": Number((t.net_kurus / 100).toFixed(2)),
      "İşlem Sayısı": t.tx_count,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(trendRows), "Aylık Trend");
  }

  const topRows = report.top_debtors.map((c, idx) => ({
    "#": idx + 1,
    Müşteri: c.full_name,
    Lakap: c.nickname || "-",
    Telefon: c.phone || "-",
    "Güncel Bakiye (₺)": Number((c.balance_kurus / 100).toFixed(2)),
    "Son İşlem": formatDateTR(c.last_tx_at),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(topRows), "En Borçlular");

  const inactiveRows = report.inactive_debtors.map((c, idx) => ({
    "#": idx + 1,
    Müşteri: c.full_name,
    Telefon: c.phone || "-",
    "Güncel Bakiye (₺)": Number((c.balance_kurus / 100).toFixed(2)),
    "Son Ödeme": formatDateTR(c.last_payment_at),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(inactiveRows), "Hareketsiz Borçlular");

  const base64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;
  return api.saveExcelAndOpen(
    `Kasa_Raporu_${report.start_date}_${report.end_date}_${timestampSuffix()}.xlsx`,
    base64,
    {
      openImmediately,
      archiveType: "period_excel",
      archiveTitle: `Kasa Raporu (${report.start_date} – ${report.end_date})`,
    }
  );
}

/**
 * İstatistik özetini ve tüm müşteri sıralamasını .xlsx olarak kaydeder.
 */
export async function exportStatisticsXlsx(
  shopName: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[],
  openImmediately = false
): Promise<string> {
  const wb = XLSX.utils.book_new();
  const sumRows = [
    { Gösterge: "İşletme", Değer: shopName },
    { Gösterge: "Tüm Zamanlar Borç (₺)", Değer: Number(((summary?.all_time_debt_kurus ?? 0) / 100).toFixed(2)) },
    { Gösterge: "Tüm Zamanlar Tahsilat (₺)", Değer: Number(((summary?.all_time_collection_kurus ?? 0) / 100).toFixed(2)) },
    { Gösterge: "Güncel Net Alacak (₺)", Değer: Number(((summary?.total_receivables_kurus ?? 0) / 100).toFixed(2)) },
    { Gösterge: "Aktif Cari Sayısı", Değer: summary?.active_customer_count ?? customers.length },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sumRows), "Genel Özet");

  const custRows = [...customers]
    .sort((a, b) => b.balance_kurus - a.balance_kurus)
    .map((c, idx) => ({
      "#": idx + 1,
      Müşteri: c.full_name,
      Telefon: c.phone || "-",
      "Toplam Borç (₺)": Number((c.total_debit_kurus / 100).toFixed(2)),
      "Toplam Tahsilat (₺)": Number((c.total_credit_kurus / 100).toFixed(2)),
      "Güncel Bakiye (₺)": Number((c.balance_kurus / 100).toFixed(2)),
      "İşlem Sayısı": c.entry_count,
    }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(custRows), "Müşteri Sıralaması");

  const base64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;
  return api.saveExcelAndOpen(
    `Istatistikler_${safeSlug(shopName)}_${timestampSuffix()}.xlsx`,
    base64,
    {
      openImmediately,
      archiveType: "stats_excel",
      archiveTitle: `İstatistik Raporu (Excel) — ${shopName}`,
    }
  );
}

/**
 * Tam dükkan JSON yedeğini doğrudan İndirilenler\VeresiyePro_Yedekler klasörüne kaydeder.
 */
export async function downloadFullShopJson(jsonText: string, shopName: string): Promise<string> {
  const filename = `VeresiyePro_TamYedek_${safeSlug(shopName)}_${timestampSuffix()}.json`;
  return api.saveTextDownload("VeresiyePro_Yedekler", filename, jsonText, {
    archiveType: "export_json",
    archiveTitle: `Tam Veri Dışa Aktarım (JSON) — ${shopName}`,
  });
}
