import * as XLSX from "xlsx";
import { api } from "./api";
import { formatDateTR, formatKurusToTL } from "./format";
import type { CustomerBalance, LedgerEntryRecord } from "../types/domain";

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Downloads a sample UTF-8 BOM semicolon-delimited CSV template that opens cleanly in Turkish Excel.
 */
export function downloadSampleImportTemplate(): void {
  const lines = [
    "Adı Soyadı;Lakap;Telefon;Adres;Bakiye;Not",
    "Ahmet Yılmaz;Köşedeki Ahmet Abi;05321112233;Güneş Apt. 3. Kat;1.250,50;Ay başı öder",
    "Ayşe Demir;;05334445566;Çınar Sok. No:4;420,00;Ekmek ve süt",
    "Şükrü Çetin;Berber Şükrü;05427778899;Meydan Cd.;85,25;",
  ];
  const bom = "\uFEFF";
  const blob = new Blob([bom + lines.join("\r\n")], {
    type: "text/csv;charset=utf-8",
  });
  triggerDownload(blob, "veresiye_ornek_sablon.csv");
}

/**
 * Müşterinin hesap ekstresini .xlsx olarak İndirilenler\VeresiyePro_Excel klasörüne
 * kaydeder, Excel'de açar ve dosya yolunu döndürür.
 */
export async function exportCustomerStatementXlsx(
  shopName: string,
  customer: CustomerBalance,
  entries: LedgerEntryRecord[]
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

  const safeName = customer.full_name.replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ]+/g, "_");
  // Saat eki: önceki dosya Excel'de açıkken de (kilitliyken) yenisi kaydedilebilsin.
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const base64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;
  return api.saveExcelAndOpen(`Ekstre_${safeName}_${stamp}.xlsx`, base64);
}

export function downloadFullShopJson(jsonText: string, shopName: string): void {
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const safeName = shopName.replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ]+/g, "_");
  const dateTag = new Date().toISOString().slice(0, 10);
  triggerDownload(blob, `VeresiyePro_TamYedek_${safeName}_${dateTag}.json`);
}
