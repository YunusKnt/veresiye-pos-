import { open } from "@tauri-apps/plugin-shell";
import { formatDateTR, formatKurusToTL } from "./format";
import type { CustomerBalance, DashboardSummary } from "../types/domain";

/**
 * Normalizes a Turkish phone number into international WhatsApp format (905XXXXXXXXX).
 */
export function normalizeTurkishPhoneForWhatsApp(rawPhone: string): string | null {
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("5")) {
    return `90${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("05")) {
    return `9${digits}`;
  }
  if (digits.length === 12 && digits.startsWith("905")) {
    return digits;
  }
  return null;
}

export function buildWhatsAppReminderUrl(
  shopName: string,
  customer: CustomerBalance
): string | null {
  const phone = normalizeTurkishPhoneForWhatsApp(customer.phone);
  if (!phone) return null;

  const today = formatDateTR(new Date().toISOString());
  const text = [
    `Merhaba ${customer.full_name},`,
    `${shopName} veresiye hesabınızın ${today} tarihi itibarıyla güncel bakiyesi: ${formatKurusToTL(
      customer.balance_kurus
    )}.`,
    `Müsait olduğunuzda uğrayabilirsiniz, iyi günler dileriz.`,
  ].join("\n");

  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

export async function openWhatsAppReminder(
  shopName: string,
  customer: CustomerBalance
): Promise<boolean> {
  const url = buildWhatsAppReminderUrl(shopName, customer);
  if (!url) return false;
  try {
    await open(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
  return true;
}

/** Günün alacak/bakiye özetini işletme sahibinin kendi WhatsApp numarasına gönderilecek metne çevirir. */
export function buildDailySummaryText(
  shopName: string,
  summary: DashboardSummary,
  debtors: CustomerBalance[]
): string {
  const top = [...debtors]
    .filter((c) => c.balance_kurus > 0)
    .sort((a, b) => b.balance_kurus - a.balance_kurus)
    .slice(0, 10);
  const lines = [
    `*${shopName} — Günlük Özet* (${formatDateTR(new Date().toISOString())})`,
    `Toplam alacak: ${formatKurusToTL(summary.total_receivables_kurus)}`,
    `Bugün borç: ${formatKurusToTL(summary.today_debt_kurus)}`,
    `Bugün tahsilat: ${formatKurusToTL(summary.today_collection_kurus)}`,
    `Vadesi geçen: ${summary.overdue_customer_count} kişi · Limit aşan: ${summary.over_limit_customer_count} kişi`,
  ];
  if (top.length > 0) {
    lines.push("", "En çok borçlular:");
    top.forEach((c, i) => lines.push(`${i + 1}. ${c.full_name} — ${formatKurusToTL(c.balance_kurus)}`));
  }
  return lines.join("\n");
}

export async function openWhatsAppSummary(rawPhone: string, text: string): Promise<boolean> {
  const phone = normalizeTurkishPhoneForWhatsApp(rawPhone);
  if (!phone) return false;
  const url = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  try {
    await open(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
  return true;
}
