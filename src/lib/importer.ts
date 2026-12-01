import * as XLSX from "xlsx";
import { api, type ExaCustomerMeta } from "./api";
import { parseTLInputToKurus } from "./format";
import type { CustomerBalance } from "../types/domain";

export type TargetField =
  | "ignore"
  | "full_name"
  | "nickname"
  | "phone"
  | "address"
  | "balance"
  | "debt"
  | "credit"
  | "note";

export interface ParsedImportFile {
  filename: string;
  encoding: "UTF-8" | "Windows-1254" | "Binary (Excel)" | "Terkon .exa";
  delimiter: string;
  headers: string[];
  rawRows: string[][];
  suggestedMapping: Record<number, TargetField>;
  /** Sihirbazda gösterilen kaynak açıklaması (örn. Terkon yedeğinin tarihi ve hareket sayısı). */
  sourceNote?: string;
  /** Terkon .exa: "Cari ID" -> limit, arşiv durumu ve tam hareket geçmişi. */
  exaMeta?: Record<string, ExaCustomerMeta>;
}

export interface ValidatedImportRow {
  rowIndex: number;
  full_name: string;
  nickname: string;
  phone: string;
  address: string;
  note: string;
  balance_kurus: number;
  isDuplicate: boolean;
  duplicateMatchName: string | null;
  errors: string[];
}

function normalizeHeader(h: string): string {
  return h
    .trim()
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function autoMapHeaders(headers: string[]): Record<number, TargetField> {
  const mapping: Record<number, TargetField> = {};
  headers.forEach((raw, idx) => {
    const h = normalizeHeader(raw);
    // Terkon Veresiye 5 başlıkları: Cari Ünvan, Bakiye, T.Borç, T.Alacak, Son İşlem
    if (/^cari id$/.test(h)) {
      mapping[idx] = "ignore";
    } else if (/^(cari )?unvan$|^cari unvan$/.test(h)) {
      mapping[idx] = "full_name";
    } else if (/^t ?borc$|^toplam borc$/.test(h)) {
      mapping[idx] = "debt";
    } else if (/^t ?alacak$|^toplam alacak$/.test(h)) {
      mapping[idx] = "credit";
    } else if (/^son islem( tarihi)?$/.test(h)) {
      mapping[idx] = "ignore";
    } else if (/(ad soyad|adi soyadi|cari adi|musteri|isim|unvan|ad)/.test(h) && !/adres/.test(h)) {
      mapping[idx] = "full_name";
    } else if (/(lakap|rumuz|kisaltma)/.test(h)) {
      mapping[idx] = "nickname";
    } else if (/(telefon|tel|gsm|cep|numara)/.test(h)) {
      mapping[idx] = "phone";
    } else if (/(adres|mahalle|daire|kat)/.test(h)) {
      mapping[idx] = "address";
    } else if (/(bakiye|kalan|net)/.test(h)) {
      mapping[idx] = "balance";
    } else if (/(borc|veresiye|tutar)/.test(h)) {
      mapping[idx] = "debt";
    } else if (/(alacak|tahsilat|odenen)/.test(h)) {
      mapping[idx] = "credit";
    } else if (/(not|aciklama|son islem|detay)/.test(h)) {
      mapping[idx] = "note";
    } else {
      mapping[idx] = "ignore";
    }
  });
  return mapping;
}

/**
 * Decodes CSV/TSV bytes trying strict UTF-8 first, then falling back to Windows-1254 (ISO-8859-9)
 * so Turkish characters (ğ, ü, ş, ı, İ, ö, ç) from legacy Windows apps never break.
 */
function decodeTurkishText(buf: ArrayBuffer): { text: string; encoding: "UTF-8" | "Windows-1254" } {
  const bytes = new Uint8Array(buf);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text: text.replace(/^\uFEFF/, ""), encoding: "UTF-8" };
  } catch {
    const text = new TextDecoder("windows-1254").decode(bytes);
    return { text, encoding: "Windows-1254" };
  }
}

function detectDelimiter(sampleLine: string): string {
  const semi = (sampleLine.match(/;/g) || []).length;
  const comma = (sampleLine.match(/,/g) || []).length;
  const tab = (sampleLine.match(/\t/g) || []).length;
  if (tab >= semi && tab >= comma && tab > 0) return "\t";
  if (semi >= comma && semi > 0) return ";";
  return ",";
}

function parseDelimitedText(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

/** İlk 15 satırda hem ünvan/ad hem bakiye/borç sütunu olan satır başlıktır; yoksa 0. */
function findHeaderRowIndex(rows: string[][]): number {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = rows[i].map(normalizeHeader);
    const hasName = cells.some((c) => /(unvan|ad soyad|adi soyadi|musteri|isim)/.test(c));
    const hasMoney = cells.some((c) => /(bakiye|borc|alacak)/.test(c));
    if (hasName && hasMoney) return i;
  }
  return 0;
}

/** "Toplam", "Genel Toplam" gibi alt toplam satırları müşteri değildir. */
function isTotalsRow(row: string[]): boolean {
  const first = row.find((c) => c.trim().length > 0);
  if (!first) return false;
  return /^(genel )?toplam\b/.test(normalizeHeader(first));
}

export async function parseImportFile(file: File): Promise<ParsedImportFile> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".exa")) {
    // Terkon / EXA Bilişim "Veresiye 5" yedeği: çözme Rust tarafında yapılır (zlib + SQLite).
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    const exa = await api.readExaBackup(bytes);
    return {
      filename: file.name,
      encoding: "Terkon .exa",
      delimiter: "—",
      headers: exa.headers,
      rawRows: exa.rows,
      suggestedMapping: autoMapHeaders(exa.headers),
      exaMeta: exa.meta,
      sourceNote:
        `Veresiye 5 yedeği${exa.firm_name ? ` · ${exa.firm_name}` : ""}` +
        `${exa.backup_date ? ` · ${exa.backup_date}` : ""} · ${exa.customer_count} cari, ` +
        `${exa.importable_movement_count.toLocaleString("tr-TR")} hareket (borç, tahsilat, limit, geçmiş tarihler) birebir aktarılacak.`,
    };
  }
  const buf = await file.arrayBuffer();

  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    const wb = XLSX.read(buf, { type: "array" });
    const firstSheet = wb.Sheets[wb.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(firstSheet, {
      header: 1,
      defval: "",
    });
    const strRows = matrix
      .map((r) => r.map((v) => String(v ?? "").trim()))
      .filter((r) => r.some((c) => c.length > 0));
    // Terkon gibi programlar tablonun üstüne başlık/tarih satırı koyabilir: gerçek başlığı bul.
    const headerIdx = findHeaderRowIndex(strRows);
    const headers = strRows[headerIdx] ?? [];
    const rawRows = strRows.slice(headerIdx + 1).filter((r) => !isTotalsRow(r));
    return {
      filename: file.name,
      encoding: "Binary (Excel)",
      delimiter: "Excel",
      headers,
      rawRows,
      suggestedMapping: autoMapHeaders(headers),
    };
  }

  if (lower.endsWith(".json")) {
    const { text, encoding } = decodeTurkishText(buf);
    const parsed = JSON.parse(text);
    const arr: Record<string, unknown>[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.customers)
      ? parsed.customers
      : [];
    const headers = arr.length > 0 ? Object.keys(arr[0]) : [];
    const rawRows = arr.map((obj) => headers.map((k) => String(obj[k] ?? "").trim()));
    return {
      filename: file.name,
      encoding,
      delimiter: "JSON",
      headers,
      rawRows,
      suggestedMapping: autoMapHeaders(headers),
    };
  }

  // CSV / TSV
  const { text, encoding } = decodeTurkishText(buf);
  const firstLine = text.split(/\r?\n/)[0] ?? "";
  const delimiter = detectDelimiter(firstLine);
  const matrix = parseDelimitedText(text, delimiter);
  const headers = matrix[0] ?? [];
  const rawRows = matrix.slice(1);

  return {
    filename: file.name,
    encoding,
    delimiter: delimiter === "\t" ? "TAB" : delimiter,
    headers,
    rawRows,
    suggestedMapping: autoMapHeaders(headers),
  };
}

export function validateImportRows(
  rawRows: string[][],
  mapping: Record<number, TargetField>,
  existingCustomers: CustomerBalance[],
  opts: { lenientPhone?: boolean } = {}
): ValidatedImportRow[] {
  const byName = new Map<string, string>();
  const byPhone = new Map<string, string>();
  for (const c of existingCustomers) {
    byName.set(c.full_name.trim().toLowerCase(), c.full_name);
    const digits = c.phone.replace(/\D/g, "");
    if (digits.length >= 10) byPhone.set(digits.slice(-10), c.full_name);
  }

  return rawRows.map((cells, idx) => {
    let full_name = "";
    let nickname = "";
    let phone = "";
    let address = "";
    let note = "";
    let balanceRaw = "";
    let debtRaw = "";
    let creditRaw = "";

    Object.entries(mapping).forEach(([colIdxStr, field]) => {
      const val = (cells[Number(colIdxStr)] ?? "").trim();
      if (!val || field === "ignore") return;
      if (field === "full_name") full_name = val;
      else if (field === "nickname") nickname = val;
      else if (field === "phone") phone = val;
      else if (field === "address") address = val;
      else if (field === "note") note = note ? `${note} | ${val}` : val;
      else if (field === "balance") balanceRaw = val;
      else if (field === "debt") debtRaw = val;
      else if (field === "credit") creditRaw = val;
    });

    const errors: string[] = [];
    if (!full_name) errors.push("Ad Soyad boş");

    if (phone && !opts.lenientPhone) {
      const digits = phone.replace(/\D/g, "");
      if (digits.length < 10) errors.push("Telefon eksik (<10 hane)");
    }

    let balance_kurus = 0;
    if (balanceRaw) {
      const parsed = parseTLInputToKurus(balanceRaw);
      if (parsed === null) errors.push(`Geçersiz bakiye: "${balanceRaw}"`);
      else balance_kurus = parsed;
    } else if (debtRaw || creditRaw) {
      const d = debtRaw ? parseTLInputToKurus(debtRaw) : 0;
      const c = creditRaw ? parseTLInputToKurus(creditRaw) : 0;
      if (d === null) errors.push(`Geçersiz borç: "${debtRaw}"`);
      if (c === null) errors.push(`Geçersiz alacak: "${creditRaw}"`);
      balance_kurus = (d ?? 0) - (c ?? 0);
    }

    const phoneKey = phone.replace(/\D/g, "").slice(-10);
    const dupMatch =
      (phoneKey.length === 10 ? byPhone.get(phoneKey) : undefined) ??
      byName.get(full_name.toLowerCase()) ??
      null;

    return {
      rowIndex: idx + 2, // 1-based Excel row (header is row 1)
      full_name,
      nickname,
      phone,
      address,
      note,
      balance_kurus,
      isDuplicate: dupMatch !== null,
      duplicateMatchName: dupMatch,
      errors,
    };
  });
}
