const trCurrencyFormatter = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Formats integer kuruş into strict Turkish Lira format: 125050 -> "1.250,50 ₺"
 */
export function formatKurusToTL(kurus: number): string {
  const tl = kurus / 100;
  return `${trCurrencyFormatter.format(tl)} ₺`;
}

/**
 * Parses Turkish user input ("1.250,50", "125,5", "125.50", "45") into exact integer kuruş.
 * Returns null if input is invalid.
 */
export function parseTLInputToKurus(raw: string): number | null {
  const cleaned = raw.trim().replace(/₺|\bTL\b|TL$/gi, "").replace(/\s+/g, "");
  if (!cleaned) return null;

  let normalized: string;
  if (cleaned.includes(",")) {
    // Turkish format: dots are thousands separators, comma is decimal separator
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else {
    normalized = cleaned;
  }

  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const [wholePart, fracPart = ""] = normalized.split(".");
  const isNeg = wholePart.startsWith("-");
  const absWhole = Number.parseInt(isNeg ? wholePart.slice(1) : wholePart, 10);
  const paddedFrac = Number.parseInt(fracPart.padEnd(2, "0"), 10);
  const totalKurus = absWhole * 100 + paddedFrac;
  return isNeg ? -totalKurus : totalKurus;
}

/**
 * Formats ISO-8601 date string as DD.MM.YYYY (tr-TR).
 */
export function formatDateTR(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}.${month}.${year}`;
}
