import * as XLSX from "xlsx";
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
  encoding: "UTF-8" | "Windows-1254" | "Binary (Excel)";
  delimiter: string;
  headers: string[];
  rawRows: string[][];
  suggestedMapping: Record<number, TargetField>;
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
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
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
    if (/(cari kodu|kod)/.test(h) && !/(unvan|ad|isim)/.test(h)) {
      mapping[idx] = "ignore";
    } else if (/(cari unvan|ad soyad|adi soyadi|cari adi|musteri|isim|unvan|ad)/.test(h) && !/adres/.test(h)) {
      mapping[idx] = "full_name";
    } else if (/(lakap|rumuz|kisaltma)/.test(h)) {
      mapping[idx] = "nickname";
    } else if (/(telefon|tel|gsm|cep|numara)/.test(h)) {
      mapping[idx] = "phone";
    } else if (/(adres|sehir|mahalle|daire|kat)/.test(h)) {
      mapping[idx] = "address";
    } else if (/(bakiye|kalan|net)/.test(h)) {
      mapping[idx] = "balance";
    } else if (/(t borc|borc|veresiye|tutar)/.test(h)) {
      mapping[idx] = "debt";
    } else if (/(t alacak|alacak|tahsilat|odenen)/.test(h)) {
      mapping[idx] = "credit";
    } else if (/(not|aciklama|son islem|detay)/.test(h)) {
      mapping[idx] = "note";
    } else {
      mapping[idx] = "ignore";
    }
  });
  return mapping;
}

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

export async function parseImportFile(file: File): Promise<ParsedImportFile> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith(".exa")) {
    throw new Error(
      ".exa dosyası eski Terkon Veresiye 5'in özel sıkıştırılmış yedek formatıdır (düz metin/Excel değildir). Eski Veresiye 5 programında üst araç çubuğundaki 'Excel'e Aktar' butonuna basıp .xls / .xlsx olarak dışa aktarın ve o Excel dosyasını buraya yükleyin."
    );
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
    const headers = strRows[0] ?? [];
    const rawRows = strRows.slice(1);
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

  const { text, encoding } = decodeTurkishText(buf);
  // Guard against binary files accidentally selected as CSV
  if (text.includes("\u0000")) {
    throw new Error(
      "Seçilen dosya metin/Excel formatında değil (ikili/sıkıştırılmış dosya). Lütfen eski programdan 'Excel'e Aktar' (.xlsx / .xls / .csv) ile dışa aktardığınız dosyayı seçin."
    );
  }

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
  existingCustomers: CustomerBalance[]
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

    if (phone) {
      const digits = phone.replace(/\D/g, "");
      if (digits.length < 10) errors.push("Telefon eksik (<10 hane)");
    }

    let balance_kurus = 0;
    if (balanceRaw) {
      // Handle Terkon Veresiye 5 format like "14.055,00 TL"
      const cleanedBal = balanceRaw.replace(/TL/gi, "").trim();
      const parsed = parseTLInputToKurus(cleanedBal);
      if (parsed === null) errors.push(`Geçersiz bakiye: "${balanceRaw}"`);
      else balance_kurus = parsed;
    } else if (debtRaw || creditRaw) {
      const d = debtRaw ? parseTLInputToKurus(debtRaw.replace(/TL/gi, "").trim()) : 0;
      const c = creditRaw ? parseTLInputToKurus(creditRaw.replace(/TL/gi, "").trim()) : 0;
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
      rowIndex: idx + 2,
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
