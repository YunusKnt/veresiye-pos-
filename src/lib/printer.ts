import { api } from "./api";
import type {
  CustomerBalance,
  DashboardSummary,
  LedgerEntryRecord,
  PeriodReport,
  ShopSettings,
} from "../types/domain";

export type PrintLayoutMode = "thermal_58" | "thermal_80" | "a4";
export type StatementLanguage = "tr" | "ar";

export interface PrintStatementOptions {
  language?: StatementLanguage;
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  highlightLastPayment?: boolean;
  shopSettings?: ShopSettings | null;
}

export interface ReportDocumentPayload {
  html: string;
  filename: string;
  title: string;
  archiveType: string;
}

const GENERIC_SHOP_NAMES = new Set([
  "",
  "veresiyepro",
  "veresiyepro market",
  "varsayilan market",
  "varsayılan market",
]);

function isGenericShopName(name?: string | null): boolean {
  return GENERIC_SHOP_NAMES.has((name ?? "").trim().toLowerCase());
}

/**
 * Resolves a clean, dignified header title for PDFs:
 * - Never shouts generic "VeresiyePro Market" at the top of a customer bill.
 * - Uses the store's custom name (or Arabic store name) when configured,
 *   otherwise falls back to a clean document title.
 */
function resolveHeaderTitles(
  shopName: string,
  shopSettings: ShopSettings | null | undefined,
  lang: StatementLanguage,
  fallbackTrTitle: string,
  fallbackArTitle: string
): { mainTitle: string; kicker: string; subLine: string } {
  const isAr = lang === "ar";
  const customTr = shopSettings?.shop_name?.trim() || shopName.trim();
  const customAr = shopSettings?.shop_name_ar?.trim() || "";
  const contactLine = [shopSettings?.phone?.trim(), shopSettings?.address?.trim()]
    .filter((x): x is string => Boolean(x))
    .join("  •  ");

  if (isAr) {
    if (customAr) {
      return {
        mainTitle: customAr,
        kicker: "كشف حساب عميل",
        subLine: contactLine,
      };
    }
    if (!isGenericShopName(customTr)) {
      return {
        mainTitle: customTr,
        kicker: "كشف حساب عميل",
        subLine: contactLine,
      };
    }
    return {
      mainTitle: fallbackArTitle,
      kicker: "ملخص الحساب",
      subLine: contactLine,
    };
  }

  if (!isGenericShopName(customTr)) {
    return {
      mainTitle: customTr,
      kicker: fallbackTrTitle.toLocaleUpperCase("tr-TR"),
      subLine: contactLine,
    };
  }
  return {
    mainTitle: fallbackTrTitle,
    kicker: "HESAP ÖZETİ",
    subLine: contactLine,
  };
}

function escapeHtml(s: string): string {
  return String(s ?? "")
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
  return `${kurus < 0 ? "-" : ""}${formatted} ₺`;
}

function formatWesternDateOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function formatMonthTR(ym: string): string {
  const [y, m] = ym.split("-");
  const months = [
    "Ocak",
    "Şubat",
    "Mart",
    "Nisan",
    "Mayıs",
    "Haziran",
    "Temmuz",
    "Ağustos",
    "Eylül",
    "Ekim",
    "Kasım",
    "Aralık",
  ];
  const idx = Number.parseInt(m ?? "", 10) - 1;
  return months[idx] ? `${months[idx]} ${y}` : ym;
}

export function filterEntriesByDate(
  entries: LedgerEntryRecord[],
  startDate?: string,
  endDate?: string
): LedgerEntryRecord[] {
  return entries.filter((e) => {
    if (e.is_voided || e.entry_type === "iptal") return false;
    const d = new Date(e.created_at);
    const localDay = Number.isNaN(d.getTime())
      ? e.created_at.slice(0, 10)
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (startDate && localDay < startDate) return false;
    if (endDate && localDay > endDate) return false;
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
 * Unified Executive PDF Design System:
 * - Clean multi-page table borders (no broken rounded-box vertical seams across page breaks)
 * - Crisp non-wrapping KPI cards & currency figures
 * - Distinct high-legibility Arabic typography (Tahoma/Arial, generous font sizes, strict RTL bidi isolation)
 */
const UNIFIED_PDF_CSS = `
  * { box-sizing: border-box; }
  body {
    color: #0f172a;
    margin: 0;
    background: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page-wrap {
    padding: 6px 8px;
    max-width: 820px;
    margin: 0 auto;
  }
  .ltr-num {
    direction: ltr;
    unicode-bidi: isolate;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* Executive Header Banner */
  .header-shell {
    border-radius: 12px;
    overflow: hidden;
    margin-bottom: 16px;
    border: 1px solid #1e3a5f;
  }
  .accent-strip {
    height: 4px;
    background: linear-gradient(90deg, #f59e0b 0%, #0ea5e9 50%, #10b981 100%);
  }
  .top-banner {
    background: linear-gradient(135deg, #0a192f 0%, #132f56 58%, #1d4ed8 100%);
    color: #ffffff;
    padding: 16px 22px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 14px;
  }
  .brand-kicker {
    font-size: 10px;
    letter-spacing: 0.9px;
    color: #93c5fd;
    font-weight: 700;
    margin-bottom: 4px;
  }
  .shop-title {
    margin: 0;
    font-size: 22px;
    font-weight: 800;
    letter-spacing: -0.2px;
    line-height: 1.25;
    color: #ffffff;
  }
  .sub-meta {
    font-size: 11.5px;
    color: #cbd5e1;
    margin-top: 4px;
  }
  .doc-badge {
    background: rgba(255, 255, 255, 0.11);
    border: 1px solid rgba(255, 255, 255, 0.24);
    border-radius: 10px;
    padding: 9px 15px;
    min-width: 195px;
    flex-shrink: 0;
  }
  .doc-badge-title {
    font-size: 10.5px;
    font-weight: 700;
    color: #bfdbfe;
    letter-spacing: 0.4px;
  }
  .doc-badge-period {
    font-size: 13px;
    font-weight: 800;
    color: #fde68a;
    margin-top: 3px;
  }
  .doc-badge-meta {
    font-size: 10.5px;
    color: #e2e8f0;
    margin-top: 3px;
  }

  /* Executive KPI Cards — Strict Single-Line Amounts */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 16px;
  }
  .kpi-card {
    border: 1px solid #e2e8f0;
    border-inline-start: 4px solid #64748b;
    border-radius: 10px;
    padding: 11px 12px;
    background: #f8fafc;
    min-width: 0;
  }
  .kpi-card.primary { background: #eff6ff; border-color: #dbeafe; border-inline-start-color: #1d4ed8; }
  .kpi-card.danger  { background: #fff1f2; border-color: #ffe4e6; border-inline-start-color: #e11d48; }
  .kpi-card.success { background: #ecfdf5; border-color: #d1fae5; border-inline-start-color: #059669; }
  .kpi-card.amber   { background: #fffbeb; border-color: #fef3c7; border-inline-start-color: #d97706; }
  .kpi-lbl {
    font-size: 9.5px;
    font-weight: 800;
    color: #475569;
    text-transform: uppercase;
    letter-spacing: 0.35px;
    line-height: 1.3;
  }
  .kpi-val {
    font-size: 15px;
    font-weight: 900;
    margin-top: 5px;
    color: #0f172a;
    white-space: nowrap;
    letter-spacing: -0.2px;
  }
  .kpi-card.primary .kpi-val { color: #1e40af; }
  .kpi-card.danger  .kpi-val { color: #be123c; }
  .kpi-card.success .kpi-val { color: #047857; }
  .kpi-card.amber   .kpi-val { color: #92400e; }
  .kpi-sub {
    font-size: 9.5px;
    color: #64748b;
    margin-top: 3px;
    font-weight: 600;
  }

  /* Section Headings */
  .section-hdr {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin: 18px 0 8px;
    padding-bottom: 5px;
    border-bottom: 2px solid #0a192f;
    break-after: avoid;
    page-break-after: avoid;
  }
  .section-title {
    font-size: 12.5px;
    font-weight: 800;
    color: #0a192f;
    letter-spacing: 0.25px;
  }
  .section-meta {
    font-size: 10.5px;
    color: #475569;
    font-weight: 700;
  }

  /* Clean Multi-Page Tables (No Broken Borders Across Page Breaks) */
  table.data-table {
    width: 100%;
    border-collapse: collapse;
    border: 1px solid #cbd5e1;
    margin-bottom: 14px;
  }
  table.data-table thead {
    display: table-header-group;
  }
  table.data-table tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  table.data-table th {
    background: #0a192f;
    color: #ffffff;
    padding: 9.5px 11px;
    font-weight: 700;
    font-size: 11.5px;
    border: 1px solid #16325b;
    white-space: nowrap;
  }
  table.data-table td {
    padding: 8.5px 11px;
    border-bottom: 1px solid #e2e8f0;
    border-inline: 1px solid #eef2f7;
    font-size: 12.5px;
    color: #1e293b;
    vertical-align: middle;
  }
  table.data-table tbody tr:nth-child(even) {
    background: #f8fafc;
  }
  table.data-table tbody tr:last-child td {
    border-bottom: 1.5px solid #94a3b8;
  }

  .debt { color: #be123c !important; }
  .credit { color: #047857 !important; }

  /* Subtle Clean Footer */
  .footer {
    margin-top: 16px;
    padding-top: 9px;
    border-top: 1px solid #cbd5e1;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    font-size: 10.5px;
    color: #64748b;
    font-weight: 600;
  }
  .footer-meta {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .footer-brand {
    font-size: 9.5px;
    color: #94a3b8;
    font-weight: 600;
    letter-spacing: 0.3px;
  }
  .sep { color: #cbd5e1; }
`;

/**
 * Builds the Unified Executive HTML document for a Customer Statement (Turkish LTR or Arabic RTL).
 */
export function buildCustomerStatementDocument(
  shopName: string,
  customer: CustomerBalance,
  allEntries: LedgerEntryRecord[],
  options: PrintStatementOptions = {}
): ReportDocumentPayload {
  const lang: StatementLanguage = options.language ?? "tr";
  const isAr = lang === "ar";
  const ss = options.shopSettings;
  const hdr = resolveHeaderTitles(
    shopName,
    ss,
    lang,
    "Müşteri Hesap Ekstresi",
    "كشف حساب عميل"
  );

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
      ? `${formatWesternDateOnly(options.startDate)} – ${formatWesternDateOnly(options.endDate)}`
      : options.startDate
      ? `${formatWesternDateOnly(options.startDate)} – ${todayStr}`
      : options.endDate
      ? `… – ${formatWesternDateOnly(options.endDate)}`
      : isAr
      ? "كامل الحساب"
      : "Tüm Kayıtlar";

  const lastPay = options.highlightLastPayment ? findLastPayment(allEntries) : null;
  const lastPayHtml = options.highlightLastPayment
    ? lastPay
      ? `<div class="last-pay">
          <div class="last-pay-label">${isAr ? "آخر دفعة مستلمة" : "SON ÖDEME (TAHSİLAT)"}</div>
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
                )}</span> tutarında ödeme alınmıştır.`
          }</div>
          <div class="last-pay-sub">${
            isAr
              ? "الجدول أدناه يعرض الحركات اعتباراً من تاريخ آخر دفعة"
              : "Aşağıdaki döküm son ödeme tarihinden itibaren listelenmiştir."
          }</div>
        </div>`
      : `<div class="last-pay last-pay-none">${
          isAr ? "لا توجد دفعات مسجلة لهذا العميل حتى الآن" : "Bu müşteri için kayıtlı ödeme bulunmuyor."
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
      const itemSummary =
        e.items && e.items.length > 0
          ? e.items.map((it) => `${it.quantity}× ${it.product_name}`).join("، ")
          : "";
      const detail = [itemSummary, cleanNote].filter(Boolean).join(" · ");

      const labelText = isAr
        ? isDebt
          ? detail
            ? `مشتريات — ${detail}`
            : "مشتريات"
          : detail
          ? `دفعة — ${detail}`
          : "دفعة نقدية"
        : isDebt
        ? detail
          ? `Alışveriş — ${detail}`
          : "Alışveriş"
        : detail
        ? `Ödeme — ${detail}`
        : "Ödeme (Tahsilat)";

      return `
        <tr>
          <td class="date-cell"><span class="ltr-num">${escapeHtml(dateStr)}</span></td>
          <td class="desc-cell">${escapeHtml(labelText)}</td>
          <td class="num-cell debt">${isDebt ? `<span class="ltr-num">${escapeHtml(formatWesternAmount(e.signed_amount_kurus))}</span>` : '<span class="dash">—</span>'}</td>
          <td class="num-cell credit">${!isDebt ? `<span class="ltr-num">${escapeHtml(formatWesternAmount(-e.signed_amount_kurus))}</span>` : '<span class="dash">—</span>'}</td>
        </tr>`;
    })
    .join("");

  const safeTitle = `${customer.full_name.replace(/[^\w\s-ğüşıöçĞÜŞİÖÇ]/g, "").trim() || "Musteri"}_${todayStr}_Ekstre_${isAr ? "AR" : "TR"}`;

  const html = `<!doctype html>
<html lang="${isAr ? "ar" : "tr"}" dir="${isAr ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(safeTitle)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm 11mm; }
  ${UNIFIED_PDF_CSS}
  body {
    direction: ${isAr ? "rtl" : "ltr"};
    font-family: ${
      isAr
        ? "'Tahoma', 'Arial', 'Segoe UI', sans-serif"
        : "'Segoe UI', 'Trebuchet MS', Arial, sans-serif"
    };
    font-size: ${isAr ? "14.5px" : "13px"};
    line-height: ${isAr ? "1.6" : "1.45"};
  }
  .brand-kicker {
    font-size: ${isAr ? "12.5px" : "10px"};
    letter-spacing: ${isAr ? "0" : "0.9px"};
  }
  .shop-title {
    font-size: ${isAr ? "25px" : "22px"};
  }
  .doc-badge {
    text-align: ${isAr ? "right" : "left"};
  }
  .doc-badge-title {
    font-size: ${isAr ? "12.5px" : "10.5px"};
  }
  .doc-badge-period {
    font-size: ${isAr ? "14px" : "13px"};
  }
  .doc-badge-meta {
    font-size: ${isAr ? "12px" : "10.5px"};
  }
  .summary-card {
    background: #f8fafc;
    border: 1.5px solid #cbd5e1;
    border-radius: 12px;
    padding: 14px 20px;
    margin-bottom: 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 14px;
  }
  .cust-kicker {
    font-size: ${isAr ? "12px" : "10px"};
    font-weight: 700;
    color: #64748b;
    margin-bottom: 2px;
  }
  .cust-name {
    font-size: ${isAr ? "22px" : "20px"};
    font-weight: 800;
    color: #0a192f;
    line-height: 1.3;
  }
  .cust-sub {
    font-size: ${isAr ? "13.5px" : "12.5px"};
    color: #475569;
    margin-top: 3px;
  }
  .total-pill {
    background: ${customer.balance_kurus > 0 ? "#fff1f2" : "#ecfdf5"};
    border: 2px solid ${customer.balance_kurus > 0 ? "#fda4af" : "#6ee7b7"};
    border-radius: 11px;
    padding: 10px 20px;
    text-align: center;
    flex-shrink: 0;
  }
  .total-pill-label {
    font-size: ${isAr ? "13px" : "11px"};
    font-weight: 800;
    color: ${customer.balance_kurus > 0 ? "#9f1239" : "#065f46"};
  }
  .total-pill-val {
    font-size: ${isAr ? "25px" : "22px"};
    font-weight: 900;
    color: ${customer.balance_kurus > 0 ? "#be123c" : "#047857"};
    margin-top: 3px;
    white-space: nowrap;
  }
  table.data-table th {
    font-size: ${isAr ? "14px" : "12px"};
    padding: ${isAr ? "11px 12px" : "9.5px 11px"};
    text-align: ${isAr ? "right" : "left"};
  }
  table.data-table th.num-col {
    text-align: ${isAr ? "left" : "right"};
  }
  table.data-table td {
    font-size: ${isAr ? "14.5px" : "13px"};
    padding: ${isAr ? "9.5px 12px" : "8.5px 11px"};
  }
  .date-cell {
    width: 17%;
    white-space: nowrap;
    font-weight: 700;
    color: #334155;
  }
  .desc-cell {
    width: 39%;
    font-weight: ${isAr ? "600" : "500"};
  }
  .num-cell {
    width: 22%;
    text-align: ${isAr ? "left" : "right"};
    white-space: nowrap;
    font-weight: 800;
  }
  .dash { color: #cbd5e1; font-weight: 400; }

  .last-pay {
    background: #ecfdf5;
    border: 2px solid #10b981;
    border-radius: 12px;
    padding: 14px 20px;
    margin-bottom: 16px;
    text-align: center;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .last-pay-none {
    background: #f1f5f9;
    border-color: #94a3b8;
    color: #334155;
    font-weight: 700;
  }
  .last-pay-label {
    font-size: ${isAr ? "13.5px" : "12px"};
    font-weight: 800;
    color: #047857;
  }
  .last-pay-text {
    font-size: ${isAr ? "19px" : "17.5px"};
    font-weight: 800;
    color: #064e3b;
    margin-top: 5px;
    line-height: 1.55;
  }
  .last-pay-amt {
    color: #047857;
    font-weight: 900;
    font-size: ${isAr ? "22px" : "20px"};
  }
  .last-pay-date {
    color: #065f46;
    font-weight: 900;
  }
  .last-pay-sub {
    font-size: ${isAr ? "12.5px" : "11.5px"};
    color: #047857;
    margin-top: 4px;
  }

  .bottom-totals {
    margin-top: 14px;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .bt-card {
    border-radius: 10px;
    padding: 11px 14px;
    border: 1.5px solid #cbd5e1;
    background: #f8fafc;
    text-align: center;
  }
  .bt-card.debt-card { background: #fff1f2; border-color: #fecdd3; }
  .bt-card.cred-card { background: #ecfdf5; border-color: #a7f3d0; }
  .bt-card.bal-card  { background: #eff6ff; border-color: #93c5fd; }
  .bt-lbl {
    font-size: ${isAr ? "13px" : "11px"};
    font-weight: 700;
    color: #475569;
  }
  .bt-val {
    font-size: ${isAr ? "17.5px" : "16px"};
    font-weight: 900;
    margin-top: 4px;
    color: #0f172a;
    white-space: nowrap;
  }
  .footer {
    font-size: ${isAr ? "12.5px" : "10.5px"};
  }
</style>
</head>
<body>
  <div class="page-wrap">
    <div class="header-shell">
      <div class="accent-strip"></div>
      <div class="top-banner">
        <div>
          <div class="brand-kicker">${escapeHtml(hdr.kicker)}</div>
          <h1 class="shop-title">${escapeHtml(hdr.mainTitle)}</h1>
          ${hdr.subLine ? `<div class="sub-meta">${escapeHtml(hdr.subLine)}</div>` : ""}
        </div>
        <div class="doc-badge">
          <div class="doc-badge-title">${isAr ? "الفترة الزمنية" : "DÖNEM ARALIĞI"}</div>
          <div class="doc-badge-period ltr-num">${escapeHtml(rangeLabel)}</div>
          <div class="doc-badge-meta">${
            isAr
              ? `تاريخ الإصدار: <span class="ltr-num">${escapeHtml(todayStr)}</span>`
              : `Düzenleme: <span class="ltr-num">${escapeHtml(todayStr)}</span>`
          }</div>
        </div>
      </div>
    </div>

    <div class="summary-card">
      <div>
        <div class="cust-kicker">${isAr ? "اسم العميل" : "MÜŞTERİ BİLGİSİ"}</div>
        <div class="cust-name">${escapeHtml(customer.full_name)}</div>
        ${
          customer.nickname || customer.phone
            ? `<div class="cust-sub">${[
                customer.nickname ? escapeHtml(customer.nickname) : "",
                customer.phone ? `<span class="ltr-num">${escapeHtml(customer.phone)}</span>` : "",
              ]
                .filter(Boolean)
                .join("  •  ")}</div>`
            : ""
        }
      </div>
      <div class="total-pill">
        <div class="total-pill-label">${
          customer.balance_kurus < 0
            ? isAr
              ? "رصيد لصالح العميل"
              : "MÜŞTERİ ALACAĞI"
            : isAr
            ? "إجمالي الدين الحالي"
            : "TOPLAM GÜNCEL BORÇ"
        }</div>
        <div class="total-pill-val ltr-num">${escapeHtml(
          formatWesternAmount(Math.abs(customer.balance_kurus))
        )}</div>
      </div>
    </div>

    ${lastPayHtml}

    <table class="data-table">
      <thead>
        <tr>
          <th>${isAr ? "التاريخ" : "Tarih"}</th>
          <th>${isAr ? "البيان" : "Açıklama"}</th>
          <th class="num-col">${isAr ? "المشتريات (دين)" : "Alışveriş (Borç)"}</th>
          <th class="num-col">${isAr ? "الدفعات (تحصيل)" : "Ödeme (Tahsilat)"}</th>
        </tr>
      </thead>
      <tbody>
        ${
          rowsHtml ||
          `<tr><td colspan="4" style="text-align:center;color:#64748b;padding:24px;">${
            isAr ? "لا توجد حركات مسجلة في هذه الفترة" : "Seçilen tarih aralığında kayıt bulunmuyor"
          }</td></tr>`
        }
      </tbody>
    </table>

    <div class="bottom-totals">
      <div class="bt-card debt-card">
        <div class="bt-lbl">${isAr ? "مجموع المشتريات في الفترة" : "Dönem Alışverişi"}</div>
        <div class="bt-val debt ltr-num">${escapeHtml(formatWesternAmount(periodDebt))}</div>
      </div>
      <div class="bt-card cred-card">
        <div class="bt-lbl">${isAr ? "مجموع الدفعات في الفترة" : "Dönem Ödemesi"}</div>
        <div class="bt-val credit ltr-num">${escapeHtml(formatWesternAmount(periodCollection))}</div>
      </div>
      <div class="bt-card bal-card">
        <div class="bt-lbl">${isAr ? "الرصيد الحالي المتبقي" : "Güncel Kalan Bakiye"}</div>
        <div class="bt-val ltr-num">${escapeHtml(formatWesternAmount(customer.balance_kurus))}</div>
      </div>
    </div>

    <div class="footer">
      <span class="footer-meta">
        ${
          isAr
            ? `<span>عدد الحركات: <strong class="ltr-num">${entries.length}</strong></span><span class="sep">•</span><span>تاريخ الإصدار: <strong class="ltr-num">${escapeHtml(todayStr)}</strong></span>`
            : `<span>Toplam <strong class="ltr-num">${entries.length}</strong> kayıt</span><span class="sep">•</span><span>Düzenleme: <strong class="ltr-num">${escapeHtml(todayStr)}</strong></span>`
        }
      </span>
      <span class="footer-brand">VeresiyePro</span>
    </div>
  </div>
</body>
</html>`;

  return {
    html,
    filename: safeTitle,
    title: `${customer.full_name} — ${isAr ? "Arapça" : "Türkçe"} Ekstre (${rangeLabel})`,
    archiveType: "customer_pdf",
  };
}

/**
 * Builds Unified Executive HTML for the Shop Period Cash/Collection Report (Kasa & Tahsilat Raporu).
 */
export function buildPeriodReportDocument(
  shopName: string,
  report: PeriodReport,
  inactiveDays: number,
  shopSettings?: ShopSettings | null
): ReportDocumentPayload {
  const todayStr = formatWesternDateOnly(new Date().toISOString());
  const hdr = resolveHeaderTitles(
    shopName,
    shopSettings,
    "tr",
    "Kasa & Tahsilat Raporu",
    "تقرير الصندوق والتحصيل"
  );
  const periodLabel = `${formatWesternDateOnly(report.start_date)} – ${formatWesternDateOnly(report.end_date)}`;

  const totalColl = Math.max(report.total_collection_kurus, 1);
  const cashPct = Math.round((report.cash_collection_kurus / totalColl) * 100);
  const cardPct = Math.round((report.card_collection_kurus / totalColl) * 100);
  const transferPct = Math.max(0, 100 - cashPct - cardPct);

  const trendRows = report.monthly_trend
    .map(
      (t) => `
      <tr>
        <td><strong>${escapeHtml(formatMonthTR(t.month_key))}</strong></td>
        <td style="text-align:center;" class="ltr-num">${t.tx_count}</td>
        <td style="text-align:right;font-weight:700;" class="debt ltr-num">${escapeHtml(formatWesternAmount(t.debt_kurus))}</td>
        <td style="text-align:right;font-weight:700;" class="credit ltr-num">${escapeHtml(formatWesternAmount(t.collection_kurus))}</td>
        <td style="text-align:right;font-weight:800;" class="ltr-num">${escapeHtml(formatWesternAmount(t.net_kurus))}</td>
      </tr>`
    )
    .join("");

  const debtorRows = report.top_debtors
    .slice(0, 15)
    .map(
      (c, i) => `
      <tr>
        <td style="text-align:center;color:#64748b;font-weight:700;">${i + 1}</td>
        <td><strong>${escapeHtml(c.full_name)}</strong>${c.nickname ? ` <span style="color:#64748b;font-size:11px;">(${escapeHtml(c.nickname)})</span>` : ""}</td>
        <td style="text-align:right;font-weight:800;" class="debt ltr-num">${escapeHtml(formatWesternAmount(c.balance_kurus))}</td>
      </tr>`
    )
    .join("");

  const inactiveRows = report.inactive_debtors
    .slice(0, 15)
    .map(
      (c, i) => `
      <tr>
        <td style="text-align:center;color:#64748b;font-weight:700;">${i + 1}</td>
        <td><strong>${escapeHtml(c.full_name)}</strong><div style="font-size:10.5px;color:#64748b;">Son ödeme: ${escapeHtml(c.last_payment_at ? formatWesternDateOnly(c.last_payment_at) : "Yok")}</div></td>
        <td style="text-align:right;font-weight:800;color:#b45309;" class="ltr-num">${escapeHtml(formatWesternAmount(c.balance_kurus))}</td>
      </tr>`
    )
    .join("");

  const html = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<title>Kasa_Raporu_${escapeHtml(report.start_date)}_${escapeHtml(report.end_date)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm 11mm; }
  ${UNIFIED_PDF_CSS}
  body { font-family: 'Segoe UI', 'Trebuchet MS', Arial, sans-serif; font-size: 12.5px; }
  .pay-strip {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .pay-box {
    border: 1px solid #cbd5e1;
    border-radius: 10px;
    padding: 10px 14px;
    background: #f8fafc;
  }
  .pay-lbl { font-size: 10.5px; font-weight: 700; color: #475569; }
  .pay-val { font-size: 15.5px; font-weight: 900; margin-top: 3px; color: #0f172a; white-space: nowrap; }
  .ratio-bar {
    height: 8px;
    border-radius: 99px;
    overflow: hidden;
    display: flex;
    background: #e2e8f0;
    margin-bottom: 16px;
  }
  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
</style>
</head>
<body>
  <div class="page-wrap">
    <div class="header-shell">
      <div class="accent-strip"></div>
      <div class="top-banner">
        <div>
          <div class="brand-kicker">${escapeHtml(hdr.kicker)}</div>
          <h1 class="shop-title">${escapeHtml(hdr.mainTitle)}</h1>
          <div class="sub-meta">${escapeHtml(hdr.subLine || "Dönemlik Finansal Özet & Tahsilat Dağılımı")}</div>
        </div>
        <div class="doc-badge">
          <div class="doc-badge-title">RAPOR DÖNEMİ</div>
          <div class="doc-badge-period ltr-num">${escapeHtml(periodLabel)}</div>
          <div class="doc-badge-meta">${report.entry_count} geçerli işlem · ${escapeHtml(todayStr)}</div>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card danger">
        <div class="kpi-lbl">Dönem Veresiye</div>
        <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(report.total_debt_kurus))}</div>
        <div class="kpi-sub">Yazılan toplam borç</div>
      </div>
      <div class="kpi-card success">
        <div class="kpi-lbl">Toplam Tahsilat</div>
        <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(report.total_collection_kurus))}</div>
        <div class="kpi-sub">Nakit + Kart + Havale</div>
      </div>
      <div class="kpi-card primary">
        <div class="kpi-lbl">Net Alacak Farkı</div>
        <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(report.net_change_kurus))}</div>
        <div class="kpi-sub">Veresiye − Tahsilat</div>
      </div>
      <div class="kpi-card amber">
        <div class="kpi-lbl">Tahsilat Oranı</div>
        <div class="kpi-val ltr-num">%${report.collection_rate_pct.toFixed(1)}</div>
        <div class="kpi-sub">Dönem geri dönüşü</div>
      </div>
    </div>

    <div class="pay-strip">
      <div class="pay-box"><div class="pay-lbl">Nakit Tahsilat (%${report.total_collection_kurus > 0 ? cashPct : 0})</div><div class="pay-val ltr-num">${escapeHtml(formatWesternAmount(report.cash_collection_kurus))}</div></div>
      <div class="pay-box"><div class="pay-lbl">Kredi Kartı (%${report.total_collection_kurus > 0 ? cardPct : 0})</div><div class="pay-val ltr-num">${escapeHtml(formatWesternAmount(report.card_collection_kurus))}</div></div>
      <div class="pay-box"><div class="pay-lbl">Havale / EFT (%${report.total_collection_kurus > 0 ? transferPct : 0})</div><div class="pay-val ltr-num">${escapeHtml(formatWesternAmount(report.transfer_collection_kurus))}</div></div>
    </div>
    ${
      report.total_collection_kurus > 0
        ? `<div class="ratio-bar">
            <div style="width:${cashPct}%;background:#10b981;"></div>
            <div style="width:${cardPct}%;background:#2563eb;"></div>
            <div style="width:${transferPct}%;background:#f59e0b;"></div>
          </div>`
        : ""
    }

    ${
      report.monthly_trend.length > 0
        ? `<div class="section-hdr"><div class="section-title">Aylık Veresiye &amp; Tahsilat Özeti</div><div class="section-meta">${report.monthly_trend.length} dönem</div></div>
          <table class="data-table">
            <thead><tr><th style="text-align:left;">Ay</th><th style="text-align:center;">İşlem</th><th style="text-align:right;">Veresiye</th><th style="text-align:right;">Tahsilat</th><th style="text-align:right;">Net Değişim</th></tr></thead>
            <tbody>${trendRows}</tbody>
          </table>`
        : ""
    }

    <div class="two-col">
      <div>
        <div class="section-hdr"><div class="section-title">En Yüksek Borçlular</div><div class="section-meta">${report.top_debtors.length} cari</div></div>
        <table class="data-table">
          <thead><tr><th style="width:32px;text-align:center;">#</th><th style="text-align:left;">Müşteri</th><th style="text-align:right;">Bakiye</th></tr></thead>
          <tbody>${debtorRows || `<tr><td colspan="3" style="text-align:center;color:#64748b;">Borçlu müşteri yok</td></tr>`}</tbody>
        </table>
      </div>
      <div>
        <div class="section-hdr"><div class="section-title">Hareketsizler (${inactiveDays}+ Gün)</div><div class="section-meta">${report.inactive_debtors.length} cari</div></div>
        <table class="data-table">
          <thead><tr><th style="width:32px;text-align:center;">#</th><th style="text-align:left;">Müşteri</th><th style="text-align:right;">Bakiye</th></tr></thead>
          <tbody>${inactiveRows || `<tr><td colspan="3" style="text-align:center;color:#64748b;">Hareketsiz borçlu yok</td></tr>`}</tbody>
        </table>
      </div>
    </div>

    <div class="footer">
      <span class="footer-meta">
        <span>Dönem: <strong class="ltr-num">${escapeHtml(periodLabel)}</strong></span>
        <span class="sep">•</span>
        <span>Düzenleme: <strong class="ltr-num">${escapeHtml(todayStr)}</strong></span>
      </span>
      <span class="footer-brand">VeresiyePro</span>
    </div>
  </div>
</body>
</html>`;

  return {
    html,
    filename: `Kasa_Raporu_${report.start_date}_${report.end_date}`,
    title: `Kasa Raporu (${periodLabel})`,
    archiveType: "period_pdf",
  };
}

/**
 * Builds Unified Executive HTML for the Shop-Wide & Customer-Ranked Statistics Report.
 */
export function buildStatisticsReportDocument(
  shopName: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[],
  shopSettings?: ShopSettings | null
): ReportDocumentPayload {
  const todayStr = formatWesternDateOnly(new Date().toISOString());
  const hdr = resolveHeaderTitles(
    shopName,
    shopSettings,
    "tr",
    "Genel İstatistik & Analiz Raporu",
    "تقرير الإحصائيات العام"
  );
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
        <td style="text-align:center;color:#64748b;font-weight:700;">${i + 1}</td>
        <td><strong>${escapeHtml(c.full_name)}</strong></td>
        <td style="text-align:right;font-weight:700;" class="debt ltr-num">${escapeHtml(formatWesternAmount(c.total_debit_kurus))}</td>
        <td style="text-align:right;font-weight:700;" class="credit ltr-num">${escapeHtml(formatWesternAmount(c.total_credit_kurus))}</td>
        <td style="text-align:right;font-weight:800;" class="ltr-num">${escapeHtml(formatWesternAmount(c.balance_kurus))}</td>
      </tr>`
      )
      .join("");

  const html = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<title>Istatistikler_${escapeHtml(todayStr)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm 11mm; }
  ${UNIFIED_PDF_CSS}
  body { font-family: 'Segoe UI', 'Trebuchet MS', Arial, sans-serif; font-size: 12px; }
  .kpi-val { font-size: 14.5px; }
</style>
</head>
<body>
  <div class="page-wrap">
    <div class="header-shell">
      <div class="accent-strip"></div>
      <div class="top-banner">
        <div>
          <div class="brand-kicker">${escapeHtml(hdr.kicker)}</div>
          <h1 class="shop-title">${escapeHtml(hdr.mainTitle)}</h1>
          <div class="sub-meta">${escapeHtml(hdr.subLine || "Tüm zamanlar ciro, tahsilat performansı ve müşteri sıralamaları")}</div>
        </div>
        <div class="doc-badge">
          <div class="doc-badge-title">GENEL ANALİZ</div>
          <div class="doc-badge-period">${customers.length} AKTİF CARİ</div>
          <div class="doc-badge-meta">Düzenleme: <span class="ltr-num">${escapeHtml(todayStr)}</span></div>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card danger">
        <div class="kpi-lbl">Tüm Zamanlar Borç</div>
        <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(allTimeDebt))}</div>
      </div>
      <div class="kpi-card success">
        <div class="kpi-lbl">Tüm Zamanlar Tahsilat</div>
        <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(allTimeCollection))}</div>
      </div>
      <div class="kpi-card primary">
        <div class="kpi-lbl">Güncel Net Alacak</div>
        <div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(totalReceivables))}</div>
      </div>
      <div class="kpi-card amber">
        <div class="kpi-lbl">Tahsilat Oranı</div>
        <div class="kpi-val ltr-num">%${rate.toFixed(1)}</div>
      </div>
    </div>

    <div class="section-hdr"><div class="section-title">1. Güncel Bakiyesi En Yüksek 20 Müşteri</div><div class="section-meta">İlk 20 cari</div></div>
    <table class="data-table">
      <thead><tr><th style="width:36px;text-align:center;">#</th><th style="text-align:left;">Müşteri</th><th style="text-align:right;width:21%;">Top. Borç</th><th style="text-align:right;width:21%;">Top. Tahsilat</th><th style="text-align:right;width:21%;">Güncel Bakiye</th></tr></thead>
      <tbody>${renderRows(topDebtors)}</tbody>
    </table>

    <div class="section-hdr"><div class="section-title">2. Tüm Zamanlarda En Çok Borç Verilen 15 Müşteri</div><div class="section-meta">İlk 15 cari</div></div>
    <table class="data-table">
      <thead><tr><th style="width:36px;text-align:center;">#</th><th style="text-align:left;">Müşteri</th><th style="text-align:right;width:21%;">Top. Borç</th><th style="text-align:right;width:21%;">Top. Tahsilat</th><th style="text-align:right;width:21%;">Güncel Bakiye</th></tr></thead>
      <tbody>${renderRows(topAllTimeDebt)}</tbody>
    </table>

    <div class="section-hdr"><div class="section-title">3. Tüm Zamanlarda En Çok Tahsilat Yapan 15 Müşteri</div><div class="section-meta">İlk 15 cari</div></div>
    <table class="data-table">
      <thead><tr><th style="width:36px;text-align:center;">#</th><th style="text-align:left;">Müşteri</th><th style="text-align:right;width:21%;">Top. Borç</th><th style="text-align:right;width:21%;">Top. Tahsilat</th><th style="text-align:right;width:21%;">Güncel Bakiye</th></tr></thead>
      <tbody>${renderRows(topPayers)}</tbody>
    </table>

    <div class="footer">
      <span class="footer-meta">
        <span>Genel İstatistik Raporu</span>
        <span class="sep">•</span>
        <span>Düzenleme: <strong class="ltr-num">${escapeHtml(todayStr)}</strong></span>
      </span>
      <span class="footer-brand">VeresiyePro</span>
    </div>
  </div>
</body>
</html>`;

  return {
    html,
    filename: `Istatistikler_${todayStr}`,
    title: `Genel İstatistik Raporu (${todayStr})`,
    archiveType: "stats_pdf",
  };
}

/** Saves any ReportDocumentPayload to PDF in Downloads\VeresiyePro_PDFler and records in Archive. */
export async function saveReportDocumentAsPdf(
  doc: ReportDocumentPayload,
  openImmediately = false
): Promise<string> {
  return api.saveHtmlAsPdf(doc.filename, doc.html, {
    openImmediately,
    archiveType: doc.archiveType,
    archiveTitle: doc.title,
  });
}

export async function printCustomerStatement(
  shopName: string,
  customer: CustomerBalance,
  allEntries: LedgerEntryRecord[],
  _mode: PrintLayoutMode,
  options: PrintStatementOptions = {},
  openImmediately = false
): Promise<string> {
  const doc = buildCustomerStatementDocument(shopName, customer, allEntries, options);
  return saveReportDocumentAsPdf(doc, openImmediately);
}

export async function printStatisticsReport(
  shopName: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[],
  shopSettings?: ShopSettings | null,
  openImmediately = false
): Promise<string> {
  const doc = buildStatisticsReportDocument(shopName, summary, customers, shopSettings);
  return saveReportDocumentAsPdf(doc, openImmediately);
}
