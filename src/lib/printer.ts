import type { CustomerBalance, LedgerEntryRecord } from "../types/domain";
import { formatDateTR, formatKurusToTL } from "./format";

export type PrintLayoutMode = "thermal_58" | "thermal_80" | "a4";
export type StatementLanguage = "tr" | "ar";

export interface PrintStatementOptions {
  language?: StatementLanguage;
  startDate?: string; // YYYY-MM-DD
  endDate?: string;   // YYYY-MM-DD
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatWesternAmount(kurus: number): string {
  const abs = Math.abs(kurus) / 100;
  const formatted = new Intl.NumberFormat("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(abs);
  return `${kurus < 0 ? "-" : ""}${formatted} TL`;
}

function formatWesternDateTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: iso, time: "" };
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return { date: `${dd}.${mm}.${yyyy}`, time: `${hh}:${mi}` };
}

function filterEntriesByDate(
  entries: LedgerEntryRecord[],
  startDate?: string,
  endDate?: string
): LedgerEntryRecord[] {
  return entries.filter((e) => {
    // Exclude voided originals and internal reversal rows from customer statement
    if (e.is_voided || e.entry_type === "iptal") return false;
    const day = e.created_at.slice(0, 10);
    if (startDate && day < startDate) return false;
    if (endDate && day > endDate) return false;
    return true;
  });
}

/**
 * Generates a clean, color-coded A4 PDF / Print or thermal POS statement
 * supporting both Turkish (LTR) and Arabic (RTL with Western 0-9 numerals)
 * and optional date-range filtering.
 */
export function printCustomerStatement(
  shopName: string,
  customer: CustomerBalance,
  allEntries: LedgerEntryRecord[],
  mode: PrintLayoutMode,
  options: PrintStatementOptions = {}
): void {
  const lang: StatementLanguage = options.language ?? "tr";
  const isAr = lang === "ar";
  const isThermal = mode === "thermal_58" || mode === "thermal_80";
  const pageWidth = mode === "thermal_58" ? "58mm" : mode === "thermal_80" ? "80mm" : "210mm";

  const entries = filterEntriesByDate(allEntries, options.startDate, options.endDate);
  const todayObj = formatWesternDateTime(new Date().toISOString());

  let periodDebt = 0;
  let periodCollection = 0;
  for (const e of entries) {
    if (e.signed_amount_kurus > 0) periodDebt += e.signed_amount_kurus;
    else periodCollection += -e.signed_amount_kurus;
  }

  const rangeLabel =
    options.startDate || options.endDate
      ? `${options.startDate || "..."} — ${options.endDate || "..."}`
      : isAr
      ? "جميع التواريخ"
      : "Tüm Tarihler";

  const rowsHtml = entries
    .map((e) => {
      const dt = formatWesternDateTime(e.created_at);
      const isDebt = e.signed_amount_kurus > 0;
      const isEdited = e.note.includes("[DÜZENLENDİ]") || e.note.includes("[DUZENLENDI]");
      const cleanNote = e.note
        .replace("[DÜZENLENDİ]", "")
        .replace("[DUZENLENDI]", "")
        .trim();
      const typeLabel = isAr
        ? e.entry_type === "borc"
          ? "دين"
          : e.entry_type === "tahsilat"
          ? "دفعة"
          : e.entry_type === "devir"
          ? "رصيد سابق"
          : "تسوية"
        : e.entry_type === "borc"
        ? "Borç"
        : e.entry_type === "tahsilat"
        ? "Tahsilat"
        : e.entry_type === "devir"
        ? "Devir"
        : "Yuvarlama";

      const editedTag = isEdited
        ? ` <span class="edited-badge">${isAr ? "معدّل" : "Düzenlendi"}</span>`
        : "";

      if (isThermal) {
        return `
          <tr>
            <td class="ltr-num">${escapeHtml(dt.date)}</td>
            <td>${escapeHtml(typeLabel)}${cleanNote ? ` · ${escapeHtml(cleanNote)}` : ""}</td>
            <td class="num ${isDebt ? "debt" : "credit"}">${isDebt ? "+" : "-"}${escapeHtml(
          formatWesternAmount(Math.abs(e.signed_amount_kurus))
        )}</td>
          </tr>`;
      }

      // A4: Clean 4-column layout — Arabic RTL has Description on Right, Date Center, Debt & Collection on Left (Western numerals)
      return `
        <tr>
          <td class="date-cell">
            <span class="ltr-num date-main">${escapeHtml(dt.date)}</span>
            ${dt.time ? `<span class="ltr-num time-sub">${escapeHtml(dt.time)}</span>` : ""}
          </td>
          <td>
            <span class="type-pill ${isDebt ? "pill-debt" : "pill-credit"}">${escapeHtml(typeLabel)}</span>
            ${editedTag}
            ${cleanNote ? `<span class="note-text">${escapeHtml(cleanNote)}</span>` : ""}
          </td>
          <td class="num debt">${isDebt ? escapeHtml(formatWesternAmount(e.signed_amount_kurus)) : "—"}</td>
          <td class="num credit">${!isDebt ? escapeHtml(formatWesternAmount(-e.signed_amount_kurus)) : "—"}</td>
        </tr>`;
    })
    .join("");

  const html = `<!doctype html>
<html lang="${isAr ? "ar" : "tr"}" dir="${isAr ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(customer.full_name)} — ${isAr ? "كشف حساب" : "Hesap Ekstresi"}</title>
<style>
  @page { size: ${isThermal ? `${pageWidth} auto` : "A4 portrait"}; margin: ${isThermal ? "3mm" : "14mm"}; }
  * { box-sizing: border-box; }
  body {
    font-family: ${
      isThermal
        ? "'Consolas', 'Courier New', monospace"
        : isAr
        ? "'Segoe UI', 'Tahoma', 'Arial', sans-serif"
        : "'Segoe UI', 'Inter', Arial, sans-serif"
    };
    font-size: ${mode === "thermal_58" ? "10px" : mode === "thermal_80" ? "11.5px" : "12.5px"};
    color: #0f172a;
    margin: 0;
    background: #fff;
    direction: ${isAr ? "rtl" : "ltr"};
  }
  .ltr-num {
    direction: ltr;
    unicode-bidi: isolate;
    font-variant-numeric: tabular-nums;
  }
  .header-card {
    background: ${isThermal ? "transparent" : "linear-gradient(135deg, #1e3a8a 0%, #2563eb 100%)"};
    color: ${isThermal ? "#0f172a" : "#ffffff"};
    border-radius: ${isThermal ? "0" : "12px"};
    padding: ${isThermal ? "0 0 8px 0" : "18px 22px"};
    border-bottom: ${isThermal ? "1px dashed #333" : "none"};
    margin-bottom: 14px;
    display: ${isThermal ? "block" : "flex"};
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .header-card h1 { margin: 0; font-size: ${isThermal ? "14px" : "20px"}; font-weight: 800; }
  .header-sub { font-size: ${isThermal ? "10px" : "12px"}; opacity: 0.9; margin-top: 4px; }
  .customer-box {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 12px 16px;
    margin-bottom: 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .cust-name { font-size: 16px; font-weight: 800; color: #0f172a; }
  .cust-meta { font-size: 12px; color: #475569; margin-top: 2px; }
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }
  .kpi {
    border-radius: 10px;
    padding: 10px 14px;
    border: 1px solid #e2e8f0;
    background: #fff;
  }
  .kpi-label { font-size: 11px; color: #64748b; font-weight: 600; }
  .kpi-val { font-size: 16px; font-weight: 800; margin-top: 3px; }
  .kpi-debt { border-color: #fecdd3; background: #fff1f2; }
  .kpi-debt .kpi-val { color: #be123c; }
  .kpi-credit { border-color: #a7f3d0; background: #ecfdf5; }
  .kpi-credit .kpi-val { color: #047857; }
  .kpi-bal { border-color: #bfdbfe; background: #eff6ff; }
  .kpi-bal .kpi-val { color: #1d4ed8; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  thead tr { background: #f1f5f9; }
  th {
    padding: ${isThermal ? "4px 2px" : "9px 10px"};
    font-weight: 700;
    font-size: ${isThermal ? "10px" : "11.5px"};
    color: #334155;
    border-bottom: 2px solid #cbd5e1;
    text-align: ${isAr ? "right" : "left"};
  }
  td {
    padding: ${isThermal ? "4px 2px" : "8px 10px"};
    border-bottom: 1px solid #e2e8f0;
    vertical-align: middle;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .date-cell { white-space: nowrap; text-align: center; }
  .date-main { font-weight: 700; color: #0f172a; display: inline-block; }
  .time-sub { font-size: 10.5px; color: #64748b; margin-inline-start: 6px; }
  .num {
    text-align: ${isAr ? "left" : "right"};
    white-space: nowrap;
    font-weight: 700;
    direction: ltr;
    unicode-bidi: isolate;
    font-variant-numeric: tabular-nums;
  }
  .debt { color: #be123c; }
  .credit { color: #047857; }
  .type-pill {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 6px;
    font-size: 10.5px;
    font-weight: 700;
  }
  .pill-debt { background: #ffe4e6; color: #9f1239; }
  .pill-credit { background: #d1fae5; color: #065f46; }
  .edited-badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 10px;
    font-weight: 700;
    background: #fef3c7;
    color: #92400e;
    margin-inline-start: 4px;
  }
  .note-text { color: #334155; margin-inline-start: 6px; font-size: 12px; }
  .footer {
    margin-top: 18px;
    padding-top: 8px;
    border-top: 1px solid #e2e8f0;
    display: flex;
    justify-content: space-between;
    font-size: 10.5px;
    color: #64748b;
  }
</style>
</head>
<body>
  <div class="header-card">
    <div>
      <h1>${escapeHtml(shopName)}</h1>
      <div class="header-sub">${isAr ? "كشف حساب عميل تفصيلي" : "Müşteri Hesap Ekstresi"}</div>
    </div>
    <div style="text-align: ${isThermal ? "center" : isAr ? "left" : "right"};">
      <div class="header-sub">${isAr ? "تاريخ الكشف" : "Tarih"}: <strong class="ltr-num">${escapeHtml(todayObj.date)}</strong></div>
      <div class="header-sub">${isAr ? "الفترة" : "Dönem"}: <span class="ltr-num">${escapeHtml(rangeLabel)}</span></div>
    </div>
  </div>

  ${
    !isThermal
      ? `
  <div class="customer-box">
    <div>
      <div class="cust-name">${escapeHtml(customer.full_name)}</div>
      <div class="cust-meta">${customer.phone ? `<span class="ltr-num">${escapeHtml(customer.phone)}</span>` : isAr ? "لا يوجد رقم هاتف" : "Telefon kayıtlı değil"}</div>
    </div>
    <div class="cust-meta">${isAr ? "عدد الحركات" : "İşlem Sayısı"}: <strong class="ltr-num">${entries.length}</strong></div>
  </div>

  <div class="kpi-row">
    <div class="kpi kpi-debt">
      <div class="kpi-label">${isAr ? "إجمالي الديون (للفترة)" : "Dönem Toplam Borç"}</div>
      <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(periodDebt))}</div>
    </div>
    <div class="kpi kpi-credit">
      <div class="kpi-label">${isAr ? "إجمالي الدفعات (للفترة)" : "Dönem Toplam Tahsilat"}</div>
      <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(periodCollection))}</div>
    </div>
    <div class="kpi kpi-bal">
      <div class="kpi-label">${isAr ? "الرصيد الحالي الإجمالي" : "Güncel Genel Bakiye"}</div>
      <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(customer.balance_kurus))}</div>
    </div>
  </div>`
      : `<div style="margin-bottom:8px;"><strong>${escapeHtml(customer.full_name)}</strong></div>`
  }

  <table>
    <thead>
      ${
        isThermal
          ? `<tr><th>${isAr ? "التاريخ" : "Tarih"}</th><th>${isAr ? "البيان" : "İşlem"}</th><th class="num">${isAr ? "المبلغ" : "Tutar"}</th></tr>`
          : `<tr>
              <th style="text-align:center;">${isAr ? "التاريخ والوقت" : "Tarih / Saat"}</th>
              <th>${isAr ? "النوع والبيان" : "Tür / Açıklama"}</th>
              <th class="num">${isAr ? "دين (Borç)" : "Borç"}</th>
              <th class="num">${isAr ? "دفعة (Tahsilat)" : "Tahsilat"}</th>
            </tr>`
      }
    </thead>
    <tbody>
      ${
        rowsHtml ||
        `<tr><td colspan="${isThermal ? 3 : 4}" style="text-align:center;color:#64748b;padding:16px;">${
          isAr ? "لا توجد حركات في هذه الفترة" : "Seçilen tarih aralığında hareket yok"
        }</td></tr>`
      }
    </tbody>
  </table>

  <div class="footer">
    <span>VeresiyePro</span>
    <span>${isAr ? "الرصيد الحالي" : "Güncel Bakiye"}: <strong class="ltr-num">${escapeHtml(
      formatWesternAmount(customer.balance_kurus)
    )}</strong></span>
  </div>
</body>
</html>`;

  printHtmlViaFrame(html);
}

/** Tauri/WebView2 window.open() popup açmaz; gizli iframe ile yazdırır. */
export function printHtmlViaFrame(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText =
    "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  const cleanup = () => window.setTimeout(() => frame.remove(), 1000);
  win.addEventListener("afterprint", cleanup);
  window.setTimeout(() => {
    win.focus();
    win.print();
    // Fallback cleanup in case afterprint never fires.
    window.setTimeout(() => frame.remove(), 120000);
  }, 250);
}

export function printDebtorList(shopName: string, customers: CustomerBalance[]): void {
  const today = formatDateTR(new Date().toISOString());
  const total = customers.reduce((a, c) => a + c.balance_kurus, 0);
  const rows = customers
    .map(
      (c, i) => `<tr>
        <td>${i + 1}</td>
        <td>${escapeHtml(c.full_name)}${c.nickname ? ` (${escapeHtml(c.nickname)})` : ""}</td>
        <td>${escapeHtml(c.phone || "")}</td>
        <td>${c.last_tx_at ? escapeHtml(formatDateTR(c.last_tx_at)) : "-"}</td>
        <td class="num">${escapeHtml(formatKurusToTL(c.balance_kurus))}</td>
      </tr>`
    )
    .join("");
  printHtmlViaFrame(`<!doctype html><html lang="tr"><head><meta charset="utf-8" />
<title>Borçlu Listesi</title>
<style>
  @page { size: A4 portrait; margin: 14mm; }
  body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 12px; color: #111; margin: 0; }
  h1 { margin: 0; font-size: 20px; }
  .meta { color: #444; margin: 4px 0 10px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 5px 7px; border-bottom: 1px solid #ddd; text-align: left; }
  th { border-bottom: 1px solid #333; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .total { margin-top: 10px; border-top: 2px solid #111; padding-top: 6px; display: flex; justify-content: space-between; font-weight: 700; font-size: 14px; }
  thead { display: table-header-group; } tr { page-break-inside: avoid; }
</style></head><body>
  <h1>${escapeHtml(shopName)}</h1>
  <div class="meta">Borçlu Listesi · ${escapeHtml(today)} · ${customers.length} kişi</div>
  <table><thead><tr><th>#</th><th>Müşteri</th><th>Telefon</th><th>Son İşlem</th><th class="num">Bakiye</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="5">Borçlu yok</td></tr>'}</tbody></table>
  <div class="total"><span>TOPLAM ALACAK</span><span class="num">${escapeHtml(formatKurusToTL(total))}</span></div>
</body></html>`);
}
