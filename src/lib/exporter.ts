import * as XLSX from "xlsx";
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

/** Base64 içeriği dosya olarak indirir (ör. uygulamanın .db yedeği). */
export function downloadBase64File(filename: string, base64: string, mime = "application/octet-stream"): void {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  triggerDownload(new Blob([bytes], { type: mime }), filename);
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
 * Exports a customer's complete immutable account statement ("Hesap Ekstresi") as .xlsx.
 */
export function exportCustomerStatementXlsx(
  shopName: string,
  customer: CustomerBalance,
  entries: LedgerEntryRecord[]
): void {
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
  XLSX.writeFile(wb, `Ekstre_${safeName}.xlsx`);
}

export function downloadFullShopJson(jsonText: string, shopName: string): void {
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const safeName = shopName.replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ]+/g, "_");
  const dateTag = new Date().toISOString().slice(0, 10);
  triggerDownload(blob, `VeresiyePro_TamYedek_${safeName}_${dateTag}.json`);
}

export function exportDebtorListXlsx(shopName: string, customers: CustomerBalance[]): void {
  const rows = customers.map((c) => ({
    "Müşteri": c.full_name,
    Lakap: c.nickname || "",
    Telefon: c.phone || "",
    "Son İşlem": c.last_tx_at ? formatDateTR(c.last_tx_at) : "",
    "Bakiye (₺)": Number((c.balance_kurus / 100).toFixed(2)),
  }));
  const total = customers.reduce((a, c) => a + c.balance_kurus, 0);
  rows.push({
    "Müşteri": "TOPLAM",
    Lakap: "",
    Telefon: "",
    "Son İşlem": "",
    "Bakiye (₺)": Number((total / 100).toFixed(2)),
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Borçlu Listesi");
  const day = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `${shopName.replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ]+/g, "_")}_Borclu_Listesi_${day}.xlsx`);
}
