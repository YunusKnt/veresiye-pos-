import { api, type ReceiptLine } from "./api";
import type { CustomerBalance, LedgerEntryRecord } from "../types/domain";

const PRINTER_KEY = "veresiye_receipt_printer";

export function getReceiptPrinter(): string | null {
  return window.localStorage.getItem(PRINTER_KEY);
}

export function setReceiptPrinter(name: string): void {
  window.localStorage.setItem(PRINTER_KEY, name);
}

// Fiş yazıcılarının yazı tiplerinde ₺ simgesi olmayabildiği için "TL" basılır.
function tl(kurus: number): string {
  const n = new Intl.NumberFormat("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(kurus) / 100);
  return `${n} TL`;
}

function dateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Tek bir borç / tahsilat kaydının kasa fişi satırları. */
export function buildReceiptLines(
  shopName: string,
  customer: CustomerBalance,
  entry: LedgerEntryRecord,
  receiptFooter = "Bilgi fişidir, mali değeri yoktur."
): ReceiptLine[] {
  const isDebt = entry.signed_amount_kurus > 0;
  const note = entry.note
    .replace("[DÜZENLENDİ]", "")
    .replace("[DUZENLENDI]", "")
    .trim();
  const balance = customer.balance_kurus;

  const lines: ReceiptLine[] = [
    { kind: "center", left: shopName, size: 14, bold: true },
    { kind: "center", left: isDebt ? "VERESİYE FİŞİ" : "TAHSİLAT FİŞİ", size: 10 },
    { kind: "rule" },
    { kind: "row", left: "Tarih", right: dateTime(entry.created_at), size: 10 },
    // Ad tek başına satırda: uzun adlar kırpılmadan alt satıra iner.
    { kind: "row", left: customer.full_name, size: 12, bold: true },
    { kind: "rule" },
  ];

  for (const it of entry.items) {
    lines.push({
      kind: "row",
      left: `${it.quantity} x ${it.product_name}`,
      right: tl(it.line_total_kurus),
      size: 10,
    });
  }
  if (note) lines.push({ kind: "row", left: note, size: 10 });

  lines.push(
    {
      kind: "row",
      left: isDebt ? "BORÇ" : "ÖDENEN",
      right: tl(entry.signed_amount_kurus),
      size: 14,
      bold: true,
    },
    { kind: "rule" },
    {
      kind: "row",
      left: balance < 0 ? "ALACAĞINIZ" : "TOPLAM BORÇ",
      right: tl(balance),
      size: 12,
      bold: true,
    },
    { kind: "center", left: receiptFooter || "Bilgi fişidir, mali değeri yoktur.", size: 8 }
  );
  return lines;
}

/** Fişi doğrudan yazıcıya gönderir; müşteri adı ve bakiye veritabanından taze okunur. */
export async function printEntryReceipt(
  shopName: string,
  entry: LedgerEntryRecord,
  printer: string,
  receiptFooter?: string
): Promise<string> {
  const customer = await api.getCustomerBalance(entry.customer_id);
  await api.printReceipt(
    printer,
    `Fiş - ${customer.full_name}`,
    buildReceiptLines(shopName, customer, entry, receiptFooter)
  );
  const kind = entry.signed_amount_kurus > 0 ? "borç" : "tahsilat";
  return `Fiş yazıcıya gönderildi: ${customer.full_name} · ${tl(entry.signed_amount_kurus)} ${kind}`;
}
