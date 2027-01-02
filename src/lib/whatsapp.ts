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

/**
 * Computes elapsed days since the customer's last payment (or last transaction if never paid).
 * Safely ignores corrupted far-future legacy dates.
 */
export function getCustomerElapsedDays(customer: CustomerBalance): number | null {
  const refIso = customer.last_payment_at || customer.last_tx_at;
  if (!refIso) return null;
  const ts = Date.parse(refIso);
  if (Number.isNaN(ts)) return null;
  const diffMs = Date.now() - ts;
  if (diffMs < 0) return null;
  return Math.floor(diffMs / (24 * 3600 * 1000));
}

export function formatElapsedDuration(days: number, lang: WhatsAppLanguage): string {
  if (lang === "ar") {
    if (days < 25) return `${days} يوماً`;
    if (days < 40) return "شهر واحد";
    if (days < 55) return "شهر ونصف";
    const months = Math.round(days / 30);
    if (months === 2) return "شهرين";
    if (months >= 3 && months <= 10) return `${months} أشهر`;
    if (months === 11 || months === 12) return "سنة تقريباً";
    return "أكثر من سنة";
  }
  if (days < 25) return `${days} gün`;
  if (days < 40) return "1 ay";
  if (days < 55) return "1,5 ay";
  const months = Math.round(days / 30);
  if (months <= 11) return `${months} ay`;
  if (months === 12) return "1 yıl";
  return "1 yıldan fazla";
}

export function buildWhatsAppReminderMessage(
  shopName: string,
  customer: CustomerBalance,
  lang: WhatsAppLanguage = "ar",
  options?: { overdueMode?: boolean }
): string {
  const today = formatWesternDateOnly(new Date().toISOString());
  const amount = formatWesternTL(customer.balance_kurus);
  const elapsedDays = getCustomerElapsedDays(customer);
  const useOverdue = Boolean(options?.overdueMode || customer.is_overdue);
  const cleanShop =
    shopName && !/^(veresiyepro|varsay[ıi]lan)/i.test(shopName.trim()) ? shopName.trim() : "";

  if (useOverdue && elapsedDays !== null && elapsedDays >= 15) {
    const dur = formatElapsedDuration(elapsedDays, lang);
    const hasPayment = Boolean(customer.last_payment_at);

    if (lang === "ar") {
      return [
        "السلام عليكم،",
        cleanShop
          ? `عميلنا الكريم، نود تذكيركم بلطف بأن رصيد حسابكم لدى ${cleanShop} والبالغ ${amount} قد تجاوز موعد الاستحقاق (مضى حوالي ${dur}${hasPayment ? " على آخر دفعة" : ""}).`
          : `عميلنا الكريم، نود تذكيركم بلطف بأن رصيد حسابكم البالغ ${amount} قد تجاوز موعد الاستحقاق (مضى حوالي ${dur}${hasPayment ? " على آخر دفعة" : ""}).`,
        "يرجى التكرم بزيارتنا في أقرب وقت لتسديد الحساب، ويعطيكم العافية.",
      ].join("\n");
    }

    return [
      "Selamünaleyküm,",
      cleanShop
        ? `Sayın müşterimiz, ${cleanShop} veresiye hesabınızdaki ${amount} tutarındaki borcunuzun vadesi geçmiştir (${hasPayment ? "son ödemeden" : "işlemden"} bu yana yaklaşık ${dur} olmuştur).`
        : `Sayın müşterimiz, veresiye hesabınızdaki ${amount} tutarındaki borcunuzun vadesi geçmiştir (${hasPayment ? "son ödemeden" : "işlemden"} bu yana yaklaşık ${dur} olmuştur).`,
      "Size zahmet en yakın zamanda hesabınızı ödemek için uğrayabilir misiniz, kolay gelsin.",
    ].join("\n");
  }

  return lang === "ar"
    ? [
        "السلام عليكم،",
        `رصيد حسابكم لغاية تاريخ ${today} هو: ${amount}.`,
        "لو سمحتوا تمرّوا لعندنا بأقرب وقت لتسديد الحساب، ويعطيكم العافية.",
      ].join("\n")
    : [
        "Selamünaleyküm,",
        `${cleanShop ? `${cleanShop} ` : ""}veresiye hesabınızın ${today} tarihi itibarıyla güncel bakiyesi: ${amount}.`,
        "Size zahmet en yakın zamanda hesabınızı ödemek için uğrayabilir misiniz, kolay gelsin.",
      ].join("\n");
}

export function buildWhatsAppUrlFromText(
  rawPhone: string,
  text: string,
  mode: WhatsAppTargetMode = "chrome"
): string | null {
  const phone = normalizeTurkishPhoneForWhatsApp(rawPhone);
  if (!phone) return null;
  const encoded = encodeURIComponent(text);
  if (mode === "app") {
    return `whatsapp://send?phone=${phone}&text=${encoded}`;
  }
  return `https://web.whatsapp.com/send?phone=${phone}&text=${encoded}`;
}

export function buildWhatsAppReminderUrl(
  shopName: string,
  customer: CustomerBalance,
  lang: WhatsAppLanguage = "ar",
  mode: WhatsAppTargetMode = "chrome",
  options?: { overdueMode?: boolean }
): string | null {
  const text = buildWhatsAppReminderMessage(shopName, customer, lang, options);
  return buildWhatsAppUrlFromText(customer.phone, text, mode);
}

export async function openWhatsAppWithText(
  rawPhone: string,
  text: string,
  mode: WhatsAppTargetMode = "chrome"
): Promise<boolean> {
  const url = buildWhatsAppUrlFromText(rawPhone, text, mode);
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

export async function openWhatsAppReminder(
  shopName: string,
  customer: CustomerBalance,
  lang: WhatsAppLanguage = "ar",
  mode: WhatsAppTargetMode = "chrome",
  options?: { overdueMode?: boolean }
): Promise<boolean> {
  const text = buildWhatsAppReminderMessage(shopName, customer, lang, options);
  return openWhatsAppWithText(customer.phone, text, mode);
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

  return openWhatsAppWithText(phone, text, mode);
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
