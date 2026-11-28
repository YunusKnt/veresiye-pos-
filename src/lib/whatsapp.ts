import { open } from "@tauri-apps/plugin-shell";
import { formatDateTR, formatKurusToTL } from "./format";
import type { CustomerBalance } from "../types/domain";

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
