export interface SavedContact {
  id: string;
  name: string;
  phone: string;
}

const STORAGE_KEY = "veresiye_google_contacts_v1";

export function loadSavedContacts(): SavedContact[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveContactsToStore(contacts: SavedContact[]): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(contacts));
}

function cleanPhone(raw: string): string {
  return raw.replace(/[^\d+]/g, "").trim();
}

function parseCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delim && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parses a Google Contacts `.csv` export OR a standard phone `.vcf` (vCard) file
 * into a clean searchable contact list (name + phone).
 */
export function parseContactsFileText(filename: string, text: string): SavedContact[] {
  const lower = filename.toLowerCase();
  const contacts: SavedContact[] = [];
  const seen = new Set<string>();

  if (lower.endsWith(".vcf") || text.includes("BEGIN:VCARD")) {
    const cards = text.split(/BEGIN:VCARD/i).slice(1);
    for (const card of cards) {
      let name = "";
      const phones: string[] = [];
      for (const rawLine of card.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (/^FN[;:]/i.test(line)) {
          name = line.slice(line.indexOf(":") + 1).trim();
        } else if (/^N[;:]/i.test(line) && !name) {
          name = line
            .slice(line.indexOf(":") + 1)
            .split(";")
            .filter(Boolean)
            .reverse()
            .join(" ")
            .trim();
        } else if (/^TEL[;:]/i.test(line)) {
          const p = cleanPhone(line.slice(line.indexOf(":") + 1));
          if (p.length >= 7) phones.push(p);
        }
      }
      for (const phone of phones) {
        const key = `${name.toLowerCase()}|${phone}`;
        if (!seen.has(key)) {
          seen.add(key);
          contacts.push({
            id: `${contacts.length + 1}_${phone}`,
            name: name || phone,
            phone,
          });
        }
      }
    }
    return contacts.sort((a, b) => a.name.localeCompare(b.name, "tr"));
  }

  // Google Contacts CSV (supports both Turkish and English column headers)
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const delim = lines[0].split(";").length > lines[0].split(",").length ? ";" : ",";
  const headers = parseCsvLine(lines[0], delim).map((h) => h.toLowerCase());

  const nameCols = headers
    .map((h, i) => ({ h, i }))
    .filter(
      ({ h }) =>
        h === "name" ||
        h === "first name" ||
        h === "last name" ||
        h === "ad" ||
        h === "soyad" ||
        h.includes("given name") ||
        h.includes("family name")
    )
    .map((x) => x.i);

  const phoneCols = headers
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => h.includes("phone") || h.includes("telefon") || h.includes("tel") || h.includes("gsm"))
    .map((x) => x.i);

  for (let r = 1; r < lines.length; r++) {
    const cols = parseCsvLine(lines[r], delim);
    const nameParts = nameCols.map((idx) => cols[idx] ?? "").filter(Boolean);
    const fullName = nameParts.join(" ").trim();
    const rawPhones = phoneCols
      .map((idx) => cols[idx] ?? "")
      .flatMap((v) => v.split(":::"))
      .map(cleanPhone)
      .filter((p) => p.length >= 7);

    for (const phone of rawPhones) {
      const displayName = fullName || phone;
      const key = `${displayName.toLowerCase()}|${phone}`;
      if (!seen.has(key)) {
        seen.add(key);
        contacts.push({
          id: `${contacts.length + 1}_${phone}`,
          name: displayName,
          phone,
        });
      }
    }
  }

  return contacts.sort((a, b) => a.name.localeCompare(b.name, "tr"));
}
