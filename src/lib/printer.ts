import { api } from "./api";
import type { CustomerBalance, DashboardSummary, LedgerEntryRecord } from "../types/domain";

export type PrintLayoutMode = "thermal_58" | "thermal_80" | "a4";
export type StatementLanguage = "tr" | "ar";

export interface PrintStatementOptions {
  language?: StatementLanguage;
  startDate?: string; // YYYY-MM-DD
  endDate?: string;   // YYYY-MM-DD
  /** "Son tahsilattan bu yana" modu: PDF üstüne son ödeme bilgisi kutusu eklenir. */
  highlightLastPayment?: boolean;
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

function formatWesternDateOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

export function filterEntriesByDate(
  entries: LedgerEntryRecord[],
  startDate?: string,
  endDate?: string
): LedgerEntryRecord[] {
  return entries.filter((e) => {
    if (e.is_voided || e.entry_type === "iptal") return false;
    const day = e.created_at.slice(0, 10);
    if (startDate && day < startDate) return false;
    if (endDate && day > endDate) return false;
    return true;
  });
}

/** Müşterinin en son (iptal/silinmemiş) tahsilat kaydı; yoksa null. */
export function findLastPayment(entries: LedgerEntryRecord[]): LedgerEntryRecord | null {
  let last: LedgerEntryRecord | null = null;
  for (const e of entries) {
    if (e.is_voided || e.entry_type === "iptal") continue;
    if (e.signed_amount_kurus >= 0) continue;
    if (!last || e.created_at > last.created_at) last = e;
  }
  return last;
}

/**
 * Generates a clean, simple, easy-to-read customer statement (PDF save / print).
 * - Turkish title: BEY BAKKAL - SÜLEYMAN (or shopName)
 * - Arabic title: بي بقال - سليمان (RTL, Western 0-9 numerals, simple everyday layout)
 */
export async function printCustomerStatement(
  shopName: string,
  customer: CustomerBalance,
  allEntries: LedgerEntryRecord[],
  mode: PrintLayoutMode,
  options: PrintStatementOptions = {}
): Promise<string | null> {
  const lang: StatementLanguage = options.language ?? "tr";
  const isAr = lang === "ar";
  const isThermal = mode === "thermal_58" || mode === "thermal_80";
  const pageWidth = mode === "thermal_58" ? "58mm" : mode === "thermal_80" ? "80mm" : "210mm";

  const displayShopName = isAr
    ? "بي بقال - سليمان"
    : shopName && shopName !== "Varsayilan Market"
    ? shopName
    : "BEY BAKKAL - SÜLEYMAN";

  const entries = filterEntriesByDate(allEntries, options.startDate, options.endDate);
  const todayStr = formatWesternDateOnly(new Date().toISOString());

  let periodDebt = 0;
  let periodCollection = 0;
  for (const e of entries) {
    if (e.signed_amount_kurus > 0) periodDebt += e.signed_amount_kurus;
    else periodCollection += -e.signed_amount_kurus;
  }

  const rangeLabel =
    options.startDate && options.endDate
      ? `${formatWesternDateOnly(options.startDate)} - ${formatWesternDateOnly(options.endDate)}`
      : options.startDate
      ? `${formatWesternDateOnly(options.startDate)} - ${todayStr}`
      : options.endDate
      ? `... - ${formatWesternDateOnly(options.endDate)}`
      : isAr
      ? "كل الحساب"
      : "Tüm Kayıtlar";

  const lastPay = options.highlightLastPayment ? findLastPayment(allEntries) : null;
  const lastPayHtml = options.highlightLastPayment
    ? lastPay
      ? `<div class="last-pay">
          <div class="last-pay-label">${isAr ? "آخر دفعة" : "SON ÖDEME (TAHSİLAT)"}</div>
          <div class="last-pay-text">${
            isAr
              ? `تم استلام دفعة بمبلغ <span class="ltr-num last-pay-amt">${escapeHtml(
                  formatWesternAmount(-lastPay.signed_amount_kurus)
                )}</span> بتاريخ <span class="ltr-num last-pay-date">${escapeHtml(
                  formatWesternDateOnly(lastPay.created_at)
                )}</span>`
              : `<span class="ltr-num last-pay-date">${escapeHtml(
                  formatWesternDateOnly(lastPay.created_at)
                )}</span> tarihinde <span class="ltr-num last-pay-amt">${escapeHtml(
                  formatWesternAmount(-lastPay.signed_amount_kurus)
                )}</span> tutarında ödeme yapılmıştır.`
          }</div>
          <div class="last-pay-sub">${
            isAr
              ? "الجدول أدناه يبدأ من تاريخ آخر دفعة"
              : "Aşağıdaki liste son ödeme tarihinden itibaren başlar."
          }</div>
        </div>`
      : `<div class="last-pay last-pay-none">${
          isAr ? "لا توجد دفعات مسجلة لهذا العميل" : "Bu müşteri için kayıtlı ödeme bulunmuyor."
        }</div>`
    : "";

  const rowsHtml = entries
    .map((e) => {
      const dateStr = formatWesternDateOnly(e.created_at);
      const isDebt = e.signed_amount_kurus > 0;
      const cleanNote = e.note
        .replace("[DÜZENLENDİ]", "")
        .replace("[DUZENLENDI]", "")
        .replace("Borç Dekontu", "")
        .replace("Tahsilat", "")
        .replace(/^—\s*/, "")
        .trim();

      const labelText = isAr
        ? isDebt
          ? cleanNote
            ? `مشتريات (${cleanNote})`
            : "مشتريات"
          : cleanNote
          ? `دفعة (${cleanNote})`
          : "دفعة"
        : isDebt
        ? cleanNote
          ? `Alışveriş (${cleanNote})`
          : "Alışveriş"
        : cleanNote
        ? `Ödeme (${cleanNote})`
        : "Ödeme";

      if (isThermal) {
        return `
          <tr>
            <td class="ltr-num">${escapeHtml(dateStr)}</td>
            <td>${escapeHtml(labelText)}</td>
            <td class="num ${isDebt ? "debt" : "credit"}">${isDebt ? "+" : "-"}${escapeHtml(
          formatWesternAmount(Math.abs(e.signed_amount_kurus))
        )}</td>
          </tr>`;
      }

      return `
        <tr>
          <td class="date-cell"><span class="ltr-num">${escapeHtml(dateStr)}</span></td>
          <td>${escapeHtml(labelText)}</td>
          <td class="num debt">${isDebt ? escapeHtml(formatWesternAmount(e.signed_amount_kurus)) : ""}</td>
          <td class="num credit">${!isDebt ? escapeHtml(formatWesternAmount(-e.signed_amount_kurus)) : ""}</td>
        </tr>`;
    })
    .join("");

  const safeTitle = `${customer.full_name.replace(/[^\w\s-]/g, "").trim() || "Musteri"}_${todayStr}_Ekstre`;

  const html = `<!doctype html>
<html lang="${isAr ? "ar" : "tr"}" dir="${isAr ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(safeTitle)}</title>
<style>
  @page { size: ${isThermal ? `${pageWidth} auto` : "A4 portrait"}; margin: ${isThermal ? "3mm" : "14mm"}; }
  @media print { .no-print { display: none !important; } }
  * { box-sizing: border-box; }
  body {
    font-family: 'Segoe UI', 'Tahoma', Arial, sans-serif;
    font-size: ${mode === "thermal_58" ? "10px" : mode === "thermal_80" ? "11.5px" : "13.5px"};
    color: #0f172a;
    margin: 0;
    background: #fff;
    direction: ${isAr ? "rtl" : "ltr"};
  }
  .no-print {
    background: #eff6ff;
    border-bottom: 2px solid #2563eb;
    padding: 10px 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    direction: ltr;
  }
  .btn-pdf {
    background: #2563eb;
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 9px 18px;
    font-weight: 700;
    font-size: 13px;
    cursor: pointer;
  }
  .page-wrap { padding: ${isThermal ? "2mm" : "16px 22px"}; max-width: 820px; margin: 0 auto; }
  .ltr-num { direction: ltr; unicode-bidi: isolate; font-variant-numeric: tabular-nums; }
  .top-banner {
    background: ${isThermal ? "transparent" : "#1e3a8a"};
    color: ${isThermal ? "#0f172a" : "#ffffff"};
    border-radius: ${isThermal ? "0" : "12px"};
    padding: ${isThermal ? "4px 0 8px 0" : "16px 20px"};
    border-bottom: ${isThermal ? "1px dashed #333" : "none"};
    margin-bottom: 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .shop-title { margin: 0; font-size: ${isThermal ? "15px" : "22px"}; font-weight: 800; }
  .sub-meta { font-size: ${isThermal ? "10px" : "12.5px"}; opacity: 0.92; }
  .summary-card {
    background: #f8fafc;
    border: 2px solid #cbd5e1;
    border-radius: 12px;
    padding: 14px 18px;
    margin-bottom: 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
  }
  .cust-name { font-size: 19px; font-weight: 800; color: #0f172a; }
  .cust-sub { font-size: 12.5px; color: #475569; margin-top: 3px; }
  .total-pill {
    background: #fff1f2;
    border: 2px solid #fda4af;
    border-radius: 10px;
    padding: 10px 18px;
    text-align: center;
  }
  .total-pill-label { font-size: 12px; font-weight: 700; color: #9f1239; }
  .total-pill-val { font-size: 22px; font-weight: 900; color: #be123c; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin-top: 4px; }
  thead tr { background: #f1f5f9; }
  th {
    padding: ${isThermal ? "4px 2px" : "10px 12px"};
    font-weight: 800;
    font-size: ${isThermal ? "10px" : "13px"};
    color: #1e293b;
    border-bottom: 2px solid #94a3b8;
    text-align: ${isAr ? "right" : "left"};
  }
  td {
    padding: ${isThermal ? "4px 2px" : "9px 12px"};
    border-bottom: 1px solid #e2e8f0;
    font-size: ${isThermal ? "10px" : "13.5px"};
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .date-cell { white-space: nowrap; font-weight: 700; color: #334155; }
  .num {
    text-align: ${isAr ? "left" : "right"};
    white-space: nowrap;
    font-weight: 800;
    direction: ltr;
    unicode-bidi: isolate;
    font-variant-numeric: tabular-nums;
  }
  .debt { color: #be123c; }
  .credit { color: #047857; }
  .last-pay {
    background: #ecfdf5;
    border: 2.5px solid #10b981;
    border-radius: 12px;
    padding: ${isThermal ? "6px 8px" : "14px 18px"};
    margin-bottom: 16px;
    text-align: center;
    page-break-inside: avoid;
  }
  .last-pay-none { background: #f1f5f9; border-color: #94a3b8; color: #334155; font-weight: 700; }
  .last-pay-label { font-size: ${isThermal ? "10px" : "12.5px"}; font-weight: 800; color: #047857; letter-spacing: 0.04em; }
  .last-pay-text { font-size: ${isThermal ? "12px" : "19px"}; font-weight: 800; color: #064e3b; margin-top: 4px; line-height: 1.5; }
  .last-pay-amt { color: #047857; font-weight: 900; font-size: ${isThermal ? "13px" : "22px"}; }
  .last-pay-date { color: #065f46; font-weight: 900; }
  .last-pay-sub { font-size: ${isThermal ? "9px" : "12px"}; color: #047857; margin-top: 4px; }
  .bottom-totals {
    margin-top: 14px;
    padding: 12px 16px;
    border-radius: 10px;
    background: #f1f5f9;
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 13px;
    font-weight: 700;
  }
</style>
</head>
<body>
  ${
    !isThermal
      ? `<div class="no-print">
          <span style="font-size:13px;font-weight:600;color:#1e3a8a;">PDF kaydetmek için yandaki butona basın → Hedef olarak <strong>"PDF olarak kaydet"</strong> seçin.</span>
          <button class="btn-pdf" onclick="window.print()">PDF Olarak Kaydet / İndir</button>
        </div>`
      : ""
  }
  <div class="page-wrap">
    <div class="top-banner">
      <div>
        <h1 class="shop-title">${escapeHtml(displayShopName)}</h1>
        <div class="sub-meta">${isAr ? "كشف حساب" : "Müşteri Hesap Listesi"} · <span class="ltr-num">${escapeHtml(rangeLabel)}</span></div>
      </div>
      <div class="sub-meta">${isAr ? "التاريخ" : "Tarih"}: <strong class="ltr-num">${escapeHtml(todayStr)}</strong></div>
    </div>

    ${
      !isThermal
        ? `<div class="summary-card">
            <div>
              <div class="cust-name">${escapeHtml(customer.full_name)}</div>
              <div class="cust-sub">${
                customer.phone
                  ? `<span class="ltr-num">${escapeHtml(customer.phone)}</span>`
                  : ""
              }</div>
            </div>
            <div class="total-pill">
              <div class="total-pill-label">${isAr ? "إجمالي الدين الحالي" : "TOPLAM GÜNCEL BORÇ"}</div>
              <div class="total-pill-val ltr-num">${escapeHtml(formatWesternAmount(customer.balance_kurus))}</div>
            </div>
          </div>`
        : `<div style="margin-bottom:8px;"><strong>${escapeHtml(customer.full_name)}</strong></div>`
    }

    ${lastPayHtml}

    <table>
      <thead>
        ${
          isThermal
            ? `<tr><th>${isAr ? "التاريخ" : "Tarih"}</th><th>${isAr ? "البيان" : "İşlem"}</th><th class="num">${isAr ? "المبلغ" : "Tutar"}</th></tr>`
            : `<tr>
                <th>${isAr ? "التاريخ" : "Tarih"}</th>
                <th>${isAr ? "البيان" : "Açıklama"}</th>
                <th class="num">${isAr ? "مشتريات (دين)" : "Alışveriş (Borç)"}</th>
                <th class="num">${isAr ? "دفعة" : "Ödeme (Tahsilat)"}</th>
              </tr>`
        }
      </thead>
      <tbody>
        ${
          rowsHtml ||
          `<tr><td colspan="${isThermal ? 3 : 4}" style="text-align:center;color:#64748b;padding:18px;">${
            isAr ? "لا توجد حركات في هذه الفترة" : "Seçilen tarih aralığında kayıt yok"
          }</td></tr>`
        }
      </tbody>
    </table>

    <div class="bottom-totals">
      <span>${isAr ? "مجموع المشتريات" : "Toplam Alışveriş"}: <strong class="debt ltr-num">${escapeHtml(formatWesternAmount(periodDebt))}</strong></span>
      <span>${isAr ? "مجموع الدفعات" : "Toplam Ödeme"}: <strong class="credit ltr-num">${escapeHtml(formatWesternAmount(periodCollection))}</strong></span>
      <span>${isAr ? "المتبقي" : "Kalan Bakiye"}: <strong class="ltr-num">${escapeHtml(formatWesternAmount(customer.balance_kurus))}</strong></span>
    </div>
  </div>
</body>
</html>`;

  if (!isThermal) {
    try {
      const savedPath = await api.saveHtmlAsPdf(safeTitle, html);
      return savedPath;
    } catch {
      // Fall back to browser print dialog if native PDF generation fails
    }
  }

  const win = window.open("", "_blank", isThermal ? "width=360,height=640" : "width=960,height=780");
  if (!win) return null;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  window.setTimeout(() => {
    win.print();
  }, 300);
  return null;
}

/**
 * Generates a clean A4 PDF report of the Shop-Wide & Customer-Ranked Statistics.
 */
export async function printStatisticsReport(
  shopName: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[]
): Promise<string | null> {
  const todayStr = formatWesternDateOnly(new Date().toISOString());
  const allTimeDebt = summary?.all_time_debt_kurus ?? 0;
  const allTimeCollection = summary?.all_time_collection_kurus ?? 0;
  const totalReceivables = summary?.total_receivables_kurus ?? 0;
  const rate =
    allTimeDebt > 0 ? Math.min(100, Math.round((allTimeCollection / allTimeDebt) * 1000) / 10) : 0;

  const topDebtors = [...customers]
    .sort((a, b) => b.balance_kurus - a.balance_kurus)
    .slice(0, 20);
  const topAllTimeDebt = [...customers]
    .sort((a, b) => b.total_debit_kurus - a.total_debit_kurus)
    .slice(0, 15);
  const topPayers = [...customers]
    .sort((a, b) => b.total_credit_kurus - a.total_credit_kurus)
    .slice(0, 15);

  const renderRows = (list: CustomerBalance[]) =>
    list
      .map(
        (c, i) => `
      <tr>
        <td>${i + 1}</td>
        <td><strong>${escapeHtml(c.full_name)}</strong></td>
        <td class="num debt">${escapeHtml(formatWesternAmount(c.total_debit_kurus))}</td>
        <td class="num credit">${escapeHtml(formatWesternAmount(c.total_credit_kurus))}</td>
        <td class="num"><strong>${escapeHtml(formatWesternAmount(c.balance_kurus))}</strong></td>
      </tr>`
      )
      .join("");

  const html = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<title>BEY_BAKKAL_Istatistikler_${escapeHtml(todayStr)}</title>
<style>
  @page { size: A4 portrait; margin: 14mm; }
  @media print { .no-print { display: none !important; } }
  body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 12px; color: #0f172a; margin: 0; }
  .no-print { background: #eff6ff; border-bottom: 2px solid #2563eb; padding: 10px 18px; display: flex; justify-content: space-between; align-items: center; }
  .btn-pdf { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 8px 16px; font-weight: 700; cursor: pointer; }
  .wrap { padding: 16px 20px; max-width: 840px; margin: 0 auto; }
  .hdr { background: #1e3a8a; color: #fff; padding: 16px 20px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
  .hdr h1 { margin: 0; font-size: 20px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
  .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 10px 12px; background: #f8fafc; }
  .card-lbl { font-size: 10.5px; color: #475569; font-weight: 700; text-transform: uppercase; }
  .card-val { font-size: 16px; font-weight: 900; margin-top: 4px; }
  h2 { font-size: 14px; margin: 18px 0 6px; color: #1e3a8a; border-bottom: 2px solid #e2e8f0; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  th, td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; text-align: left; }
  th { background: #f1f5f9; font-size: 11px; font-weight: 700; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .debt { color: #be123c; }
  .credit { color: #047857; }
</style>
</head>
<body>
  <div class="no-print">
    <span><strong>PDF kaydetmek için:</strong> Butona basıp <em>"PDF olarak kaydet"</em> seçin.</span>
    <button class="btn-pdf" onclick="window.print()">İstatistikleri PDF İndir</button>
  </div>
  <div class="wrap">
    <div class="hdr">
      <div><h1>${escapeHtml(shopName || "BEY BAKKAL - SÜLEYMAN")}</h1><div>Genel Veresiye İstatistik &amp; Analiz Raporu</div></div>
      <div>Tarih: <strong>${escapeHtml(todayStr)}</strong></div>
    </div>
    <div class="grid">
      <div class="card"><div class="card-lbl">Tüm Zamanlar Borç</div><div class="card-val debt">${escapeHtml(formatWesternAmount(allTimeDebt))}</div></div>
      <div class="card"><div class="card-lbl">Tüm Zamanlar Tahsilat</div><div class="card-val credit">${escapeHtml(formatWesternAmount(allTimeCollection))}</div></div>
      <div class="card"><div class="card-lbl">Güncel Net Alacak</div><div class="card-val">${escapeHtml(formatWesternAmount(totalReceivables))}</div></div>
      <div class="card"><div class="card-lbl">Tahsilat Oranı</div><div class="card-val">%${rate.toFixed(1)}</div></div>
    </div>

    <h2>1. Güncel Bakiyesi En Yüksek 20 Müşteri</h2>
    <table><thead><tr><th>#</th><th>Müşteri</th><th class="num">Top. Borç</th><th class="num">Top. Tahsilat</th><th class="num">Güncel Bakiye</th></tr></thead><tbody>${renderRows(topDebtors)}</tbody></table>

    <h2>2. Tüm Zamanlarda En Çok Borç Verilen 15 Müşteri</h2>
    <table><thead><tr><th>#</th><th>Müşteri</th><th class="num">Top. Borç</th><th class="num">Top. Tahsilat</th><th class="num">Güncel Bakiye</th></tr></thead><tbody>${renderRows(topAllTimeDebt)}</tbody></table>

    <h2>3. Tüm Zamanlarda En Çok Tahsilat Yapan 15 Müşteri</h2>
    <table><thead><tr><th>#</th><th>Müşteri</th><th class="num">Top. Borç</th><th class="num">Top. Tahsilat</th><th class="num">Güncel Bakiye</th></tr></thead><tbody>${renderRows(topPayers)}</tbody></table>
  </div>
</body>
</html>`;

  const statsTitle = `BEY_BAKKAL_Istatistikler_${todayStr}`;
  try {
    const savedPath = await api.saveHtmlAsPdf(statsTitle, html);
    return savedPath;
  } catch {
    const win = window.open("", "_blank", "width=960,height=780");
    if (!win) return null;
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    window.setTimeout(() => {
      win.print();
    }, 300);
    return null;
  }
}
