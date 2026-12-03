import { open } from "@tauri-apps/plugin-shell";
import { api } from "./api";
import { formatDateTR, formatKurusToTL } from "./format";
import type { CustomerBalance, DashboardSummary } from "../types/domain";

export type WhatsAppLanguage = "ar" | "tr";
export type WhatsAppTargetMode = "app" | "chrome";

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
  if (digits.length >= 11 && digits.length <= 15) {
    return digits;
  }
  return null;
}

function formatWesternTL(kurus: number): string {
  const abs = Math.abs(kurus) / 100;
  const formatted = new Intl.NumberFormat("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(abs);
  return `${kurus < 0 ? "-" : ""}${formatted} TL`;
}

function formatWesternDateOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

export function buildWhatsAppReminderMessage(
  shopName: string,
  customer: CustomerBalance,
  lang: WhatsAppLanguage = "ar"
): string {
  const today = formatWesternDateOnly(new Date().toISOString());
  const amount = formatWesternTL(customer.balance_kurus);

  return lang === "ar"
    ? [
        "السلام عليكم ورحمة الله وبركاته،",
        `حبينا نذكّركم بكل لطف إنو رصيد حسابكم لغاية تاريخ ${today} هو: ${amount}.`,
        "بانتظار تشريفكم وزيارتكم بأقرب وقت يناسبكم، ولكم كل الشكر والتقدير.",
      ].join("\n")
    : [
        "Selamünaleyküm,",
        `${shopName} veresiye hesabınızın ${today} tarihi itibarıyla güncel bakiyesi: ${amount}.`,
        "Müsait olduğunuzda uğramanızı rica eder, hayırlı günler dileriz.",
      ].join("\n");
}

export function buildWhatsAppReminderUrl(
  shopName: string,
  customer: CustomerBalance,
  lang: WhatsAppLanguage = "ar",
  mode: WhatsAppTargetMode = "chrome"
): string | null {
  const phone = normalizeTurkishPhoneForWhatsApp(customer.phone);
  if (!phone) return null;

  const text = buildWhatsAppReminderMessage(shopName, customer, lang);
  const encoded = encodeURIComponent(text);

  if (mode === "app") {
    return `whatsapp://send?phone=${phone}&text=${encoded}`;
  }
  return `https://web.whatsapp.com/send?phone=${phone}&text=${encoded}`;
}

export async function openWhatsAppReminder(
  shopName: string,
  customer: CustomerBalance,
  lang: WhatsAppLanguage = "ar",
  mode: WhatsAppTargetMode = "chrome"
): Promise<boolean> {
  const url = buildWhatsAppReminderUrl(shopName, customer, lang, mode);
  if (!url) return false;
  try {
    await api.openWhatsAppTarget(url, mode);
    return true;
  } catch {
    try {
      await open(url);
      return true;
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
      return true;
    }
  }
}

export async function openOwnerDailyBackupWhatsApp(
  shopName: string,
  ownerPhone: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[],
  mode: WhatsAppTargetMode = "chrome"
): Promise<boolean> {
  const phone = normalizeTurkishPhoneForWhatsApp(ownerPhone);
  if (!phone) return false;

  const today = formatDateTR(new Date().toISOString());
  const topLines = customers
    .filter((c) => c.balance_kurus > 0)
    .slice(0, 20)
    .map((c, idx) => `${idx + 1}. ${c.full_name}: ${formatKurusToTL(c.balance_kurus)}`);

  const text = [
    `[${shopName} — GÜNLÜK VERESİYE ÖZET YEDEK · ${today}]`,
    `Toplam Alacak: ${formatKurusToTL(summary?.total_receivables_kurus ?? 0)}`,
    `Tüm Zamanlar Borç: ${formatKurusToTL(summary?.all_time_debt_kurus ?? 0)}`,
    `Tüm Zamanlar Tahsilat: ${formatKurusToTL(summary?.all_time_collection_kurus ?? 0)}`,
    `Bugünkü Veresiye: ${formatKurusToTL(summary?.today_debt_kurus ?? 0)}`,
    `Bugünkü Tahsilat: ${formatKurusToTL(summary?.today_collection_kurus ?? 0)}`,
    `Aktif Cari: ${summary?.active_customer_count ?? customers.length}`,
    "",
    "En Yüksek Bakiyeler:",
    ...(topLines.length > 0 ? topLines : ["Borçlu müşteri yok."]),
  ].join("\n");

  const encoded = encodeURIComponent(text);
  const url =
    mode === "app"
      ? `whatsapp://send?phone=${phone}&text=${encoded}`
      : `https://web.whatsapp.com/send?phone=${phone}&text=${encoded}`;

  try {
    await api.openWhatsAppTarget(url, mode);
    return true;
  } catch {
    try {
      await open(url);
      return true;
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
      return true;
    }
  }
}

export function buildDailySummaryText(
  shopName: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[]
): string {
  const today = formatDateTR(new Date().toISOString());
  const topLines = customers
    .filter((c) => c.balance_kurus > 0)
    .slice(0, 20)
    .map((c, idx) => `${idx + 1}. ${c.full_name}: ${formatKurusToTL(c.balance_kurus)}`);
  return [
    `[${shopName} — GÜNLÜK VERESİYE ÖZETİ · ${today}]`,
    `Toplam Alacak: ${formatKurusToTL(summary?.total_receivables_kurus ?? 0)}`,
    `Bugünkü Veresiye: ${formatKurusToTL(summary?.today_debt_kurus ?? 0)}`,
    `Bugünkü Tahsilat: ${formatKurusToTL(summary?.today_collection_kurus ?? 0)}`,
    "",
    ...(topLines.length > 0 ? topLines : ["Borçlu müşteri yok."]),
  ].join("\n");
}

export async function openDailySummary(
  shopName: string,
  ownerPhone: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[]
): Promise<boolean> {
  return openOwnerDailyBackupWhatsApp(shopName, ownerPhone, summary, customers, "chrome");
}
