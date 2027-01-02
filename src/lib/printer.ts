import { api } from "./api";
import { EMBEDDED_PDF_FONTS_CSS } from "./pdfFonts";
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
  /** When true, filters strictly by timestamp/order from the last payment onward (excludes same-day pre-payment purchases). */
  sinceLastPayment?: boolean;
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
 * Resolves a clean, dignified executive letterhead title:
 * - Never prints generic "VeresiyePro Market" as the top headline.
 * - Uses the store's custom name (or Arabic store name) when configured,
 *   otherwise shows the clean document title directly.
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
      kicker: "بيان مالي معتمد",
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

function entryTimeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Chronological comparator ascending (oldest first) handling mixed timezones + UUIDv7 tie-breaking. */
export function compareEntriesAsc(a: LedgerEntryRecord, b: LedgerEntryRecord): number {
  const diff = entryTimeMs(a.created_at) - entryTimeMs(b.created_at);
  if (diff !== 0) return diff;
  return a.id.localeCompare(b.id);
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
    if (!last || compareEntriesAsc(last, e) < 0) last = e;
  }
  return last;
}

/**
 * Unified statement entry filter:
 * - In `sinceLastPayment` mode: includes the last payment itself as the bottom anchor row
 *   plus ONLY entries strictly AFTER that payment's timestamp/order (so same-day purchases
 *   made BEFORE the payment are NEVER leaked into the statement).
 * - Otherwise: standard local calendar date range filter.
 * Always returns entries sorted newest-first.
 */
export function filterEntriesForStatement(
  allEntries: LedgerEntryRecord[],
  options: Pick<PrintStatementOptions, "startDate" | "endDate" | "sinceLastPayment" | "highlightLastPayment"> = {}
): LedgerEntryRecord[] {
  const active = allEntries.filter((e) => !e.is_voided && e.entry_type !== "iptal");
  let filtered: LedgerEntryRecord[];
  const useLastPayMode = Boolean(options.sinceLastPayment || options.highlightLastPayment);
  const lastPay = useLastPayMode ? findLastPayment(active) : null;

  if (useLastPayMode && lastPay) {
    filtered = active.filter((e) => e.id === lastPay.id || compareEntriesAsc(lastPay, e) < 0);
  } else {
    filtered = filterEntriesByDate(active, options.startDate, options.endDate);
  }

  return filtered.sort((a, b) => compareEntriesAsc(b, a));
}

/**
 * Private Banking / Executive Financial Statement Design System:
 * - Embedded offline IBM Plex Sans Arabic + IBM Plex Sans fonts
 * - Crisp white letterhead with deep navy (#132238) + warm gold (#C6923A) accent rule
 * - Structured hero summary strip on Page 1
 * - Multi-page clean table borders with repeating headers and zero vertical border breaks
 */
const BANKING_PDF_CSS = `
  ${EMBEDDED_PDF_FONTS_CSS}
  * { box-sizing: border-box; }
  body {
    color: #0f172a;
    margin: 0;
    background: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page-wrap {
    padding: 4px 6px;
    max-width: 820px;
    margin: 0 auto;
  }
  .ltr-num {
    direction: ltr;
    unicode-bidi: isolate;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* Refined Private-Banking Letterhead */
  .top-rule {
    display: flex;
    height: 4px;
    border-radius: 2px;
    overflow: hidden;
    margin-bottom: 14px;
  }
  .top-rule-navy { flex: 3; background: #132238; }
  .top-rule-gold { flex: 1; background: #c6923a; }

  .letterhead {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 18px;
    padding-bottom: 14px;
    margin-bottom: 16px;
    border-bottom: 1.5px solid #132238;
  }
  .brand-kicker {
    display: inline-block;
    font-size: 10.5px;
    font-weight: 700;
    color: #9a6b20;
    background: #fdf8ee;
    border: 1px solid #ecd6a8;
    border-radius: 999px;
    padding: 2px 10px;
    letter-spacing: 0.6px;
    margin-bottom: 6px;
  }
  .shop-title {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    color: #132238;
    letter-spacing: -0.3px;
    line-height: 1.2;
  }
  .sub-meta {
    font-size: 11.5px;
    color: #64748b;
    margin-top: 4px;
    font-weight: 400;
  }
  .meta-box {
    display: grid;
    grid-template-columns: auto auto;
    column-gap: 14px;
    row-gap: 4px;
    background: #f8fafc;
    border: 1px solid #dce3ec;
    border-radius: 9px;
    padding: 9px 14px;
    font-size: 11.5px;
    flex-shrink: 0;
  }
  .meta-k {
    color: #64748b;
    font-weight: 600;
    white-space: nowrap;
  }
  .meta-v {
    color: #0f172a;
    font-weight: 700;
    white-space: nowrap;
  }

  /* Executive KPI Cards — Single-Line Precision */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 16px;
  }
  .kpi-card {
    border: 1px solid #dce3ec;
    border-top: 3px solid #132238;
    border-radius: 9px;
    padding: 11px 12px;
    background: #f8fafc;
    min-width: 0;
  }
  .kpi-card.primary { border-top-color: #1d4ed8; background: #f8fbff; }
  .kpi-card.danger  { border-top-color: #b91c1c; background: #fffafa; }
  .kpi-card.success { border-top-color: #047857; background: #f5fcf9; }
  .kpi-card.amber   { border-top-color: #c6923a; background: #fdfbf5; }
  .kpi-lbl {
    font-size: 10px;
    font-weight: 700;
    color: #475569;
    text-transform: uppercase;
    letter-spacing: 0.35px;
    line-height: 1.3;
  }
  .kpi-val {
    font-size: 15px;
    font-weight: 700;
    margin-top: 5px;
    color: #0f172a;
    white-space: nowrap;
    letter-spacing: -0.2px;
  }
  .kpi-card.primary .kpi-val { color: #1e40af; }
  .kpi-card.danger  .kpi-val { color: #b91c1c; }
  .kpi-card.success .kpi-val { color: #047857; }
  .kpi-card.amber   .kpi-val { color: #92400e; }
  .kpi-sub {
    font-size: 9.5px;
    color: #64748b;
    margin-top: 3px;
    font-weight: 400;
  }

  /* Section Headings */
  .section-hdr {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin: 18px 0 8px;
    padding-bottom: 5px;
    border-bottom: 1.5px solid #132238;
    break-after: avoid;
    page-break-after: avoid;
  }
  .section-title {
    font-size: 12.5px;
    font-weight: 700;
    color: #132238;
    letter-spacing: 0.15px;
  }
  .section-meta {
    font-size: 10.5px;
    color: #64748b;
    font-weight: 600;
  }

  /* Clean Multi-Page Bank Statement Table */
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
    background: #132238;
    color: #ffffff;
    padding: 9px 11px;
    font-weight: 600;
    font-size: 11.5px;
    border-bottom: 2.5px solid #c6923a;
    border-inline: 1px solid #1e3454;
    white-space: nowrap;
  }
  table.data-table td {
    padding: 8px 11px;
    border-bottom: 1px solid #e2e8f0;
    border-inline: 1px solid #eef2f7;
    font-size: 12.5px;
    color: #1e293b;
    vertical-align: middle;
  }
  table.data-table tbody tr:nth-child(even) {
    background: #f8fafc;
  }
  table.data-table tbody tr.pay-row {
    background: #f0fdf4 !important;
  }
  table.data-table tbody tr.total-row td {
    background: #f1f5f9;
    border-top: 2px solid #132238;
    border-bottom: 2px solid #132238;
    font-weight: 700;
    color: #0f172a;
    padding-top: 10px;
    padding-bottom: 10px;
  }

  .debt { color: #b91c1c !important; }
  .credit { color: #047857 !important; }

  /* Subtle Quiet Footer */
  .footer {
    margin-top: 14px;
    padding-top: 8px;
    border-top: 1px solid #dce3ec;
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
    letter-spacing: 0.4px;
  }
  .sep { color: #cbd5e1; }
`;

/**
 * Builds the Private-Banking Executive HTML document for a Customer Statement
 * (Turkish LTR or Arabic RTL) with embedded IBM Plex Sans Arabic & IBM Plex Sans.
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

  const entries = filterEntriesForStatement(allEntries, options);
  const todayStr = formatWesternDateOnly(new Date().toISOString());

  let periodDebt = 0;
  let periodCollection = 0;
  for (const e of entries) {
    if (e.signed_amount_kurus > 0) periodDebt += e.signed_amount_kurus;
    else periodCollection += -e.signed_amount_kurus;
  }

  const useLastPayBanner = Boolean(options.highlightLastPayment || options.sinceLastPayment);
  const lastPay = useLastPayBanner ? findLastPayment(allEntries) : null;

  const rangeLabel =
    useLastPayBanner && lastPay
      ? `${formatWesternDateOnly(lastPay.created_at)} – ${todayStr}`
      : options.startDate && options.endDate
      ? `${formatWesternDateOnly(options.startDate)} – ${formatWesternDateOnly(options.endDate)}`
      : options.startDate
      ? `${formatWesternDateOnly(options.startDate)} – ${todayStr}`
      : options.endDate
      ? `… – ${formatWesternDateOnly(options.endDate)}`
      : isAr
      ? "كامل الحساب"
      : "Tüm Kayıtlar";

  // Net change strictly AFTER last payment (used to show exact remaining balance right after last payment)
  const netAfterLastPay = lastPay
    ? entries
        .filter((e) => e.id !== lastPay.id)
        .reduce((acc, e) => acc + e.signed_amount_kurus, 0)
    : 0;
  const remainingRightAfterLastPay = customer.balance_kurus - netAfterLastPay;

  const lastPayHtml = useLastPayBanner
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
            remainingRightAfterLastPay !== 0
              ? isAr
                ? `الرصيد المتبقي بعد الدفعة: <strong class="ltr-num">${escapeHtml(
                    formatWesternAmount(remainingRightAfterLastPay)
                  )}</strong>  +  المشتريات اللاحقة: <strong class="ltr-num">${escapeHtml(
                    formatWesternAmount(periodDebt)
                  )}</strong>  =  إجمالي الدين الحالي: <strong class="ltr-num">${escapeHtml(
                    formatWesternAmount(customer.balance_kurus)
                  )}</strong>`
                : `Ödeme sonrası kalan önceki bakiye: <strong class="ltr-num">${escapeHtml(
                    formatWesternAmount(remainingRightAfterLastPay)
                  )}</strong>  +  Sonraki alışverişler: <strong class="ltr-num">${escapeHtml(
                    formatWesternAmount(periodDebt)
                  )}</strong>  =  Güncel Borç: <strong class="ltr-num">${escapeHtml(
                    formatWesternAmount(customer.balance_kurus)
                  )}</strong>`
              : isAr
              ? "تم تصفية الحساب السابق بهذه الدفعة؛ الجدول أدناه يعرض الحركات اللاحقة فقط."
              : "Önceki hesap bu ödeme ile sıfırlanmıştır; aşağıdaki döküm yalnızca son ödemeden sonraki alışverişleri içerir."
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
        .replace(/^[\s—–-]+/, "")
        .trim();
      const itemSummary =
        e.items && e.items.length > 0
          ? e.items.map((it) => `${it.quantity}× ${it.product_name}`).join("، ")
          : "";
      const detail = [itemSummary, cleanNote].filter(Boolean).join(" · ");

      const mainLabel = isAr
        ? isDebt
          ? "مشتريات"
          : "دفعة نقدية"
        : isDebt
        ? "Alışveriş"
        : "Tahsilat (Ödeme)";

      return `
        <tr class="${isDebt ? "" : "pay-row"}">
          <td class="date-cell"><span class="ltr-num">${escapeHtml(dateStr)}</span></td>
          <td class="desc-cell">
            <span class="type-dot ${isDebt ? "dot-debt" : "dot-credit"}"></span>
            <span class="desc-main">${escapeHtml(mainLabel)}</span>${
              detail ? `<span class="desc-detail"> — ${escapeHtml(detail)}</span>` : ""
            }
          </td>
          <td class="num-cell debt">${
            isDebt
              ? `<span class="ltr-num">${escapeHtml(formatWesternAmount(e.signed_amount_kurus))}</span>`
              : '<span class="dash">—</span>'
          }</td>
          <td class="num-cell credit">${
            !isDebt
              ? `<span class="ltr-num">${escapeHtml(formatWesternAmount(-e.signed_amount_kurus))}</span>`
              : '<span class="dash">—</span>'
          }</td>
        </tr>`;
    })
    .join("");

  const safeTitle = `${customer.full_name.replace(/[^\w\s-ğüşıöçĞÜŞİÖÇ]/g, "").trim() || "Musteri"}_${todayStr}_Ekstre_${isAr ? "AR" : "TR"}`;
  const balancePositive = customer.balance_kurus > 0;
  const balanceLabel =
    customer.balance_kurus < 0
      ? isAr
        ? "رصيد لصالح العميل"
        : "Müşteri Alacağı"
      : isAr
      ? "إجمالي الدين الحالي"
      : "Toplam Güncel Borç";

  const html = `<!doctype html>
<html lang="${isAr ? "ar" : "tr"}" dir="${isAr ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(safeTitle)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm 11mm; }
  ${BANKING_PDF_CSS}
  body {
    direction: ${isAr ? "rtl" : "ltr"};
    font-family: ${
      isAr
        ? "'IBM Plex Sans Arabic', 'IBM Plex Sans', 'Segoe UI', sans-serif"
        : "'IBM Plex Sans', 'IBM Plex Sans Arabic', 'Segoe UI', sans-serif"
    };
    font-size: ${isAr ? "14px" : "12.5px"};
    line-height: ${isAr ? "1.65" : "1.45"};
  }
  .brand-kicker {
    font-size: ${isAr ? "12.5px" : "10px"};
    letter-spacing: ${isAr ? "0" : "0.7px"};
    padding: ${isAr ? "3px 12px" : "2px 10px"};
  }
  .shop-title {
    font-size: ${isAr ? "25px" : "23px"};
  }
  .meta-box {
    font-size: ${isAr ? "12.5px" : "11.5px"};
    text-align: ${isAr ? "right" : "left"};
  }
  .meta-v {
    text-align: ${isAr ? "left" : "right"};
  }

  /* Cohesive Hero Account Card */
  .account-card {
    border: 1px solid #cbd5e1;
    border-radius: 11px;
    overflow: hidden;
    margin-bottom: 16px;
    background: #ffffff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .account-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 14px;
    padding: 13px 18px;
    background: #f8fafc;
    border-bottom: 1px solid #e2e8f0;
  }
  .cust-kicker {
    font-size: ${isAr ? "12px" : "10px"};
    font-weight: 600;
    color: #64748b;
    letter-spacing: ${isAr ? "0" : "0.5px"};
    text-transform: ${isAr ? "none" : "uppercase"};
  }
  .cust-name {
    font-size: ${isAr ? "21px" : "19.5px"};
    font-weight: 700;
    color: #132238;
    line-height: 1.3;
    margin-top: 1px;
  }
  .cust-sub {
    font-size: ${isAr ? "13px" : "12px"};
    color: #475569;
    margin-top: 2px;
  }
  .status-chip {
    font-size: ${isAr ? "12px" : "10.5px"};
    font-weight: 700;
    padding: 4px 12px;
    border-radius: 999px;
    white-space: nowrap;
    background: ${balancePositive ? "#fef2f2" : "#ecfdf5"};
    color: ${balancePositive ? "#b91c1c" : "#047857"};
    border: 1px solid ${balancePositive ? "#fecaca" : "#a7f3d0"};
  }

  /* 3-Column Financial Metrics Strip inside Account Card */
  .metrics-strip {
    display: grid;
    grid-template-columns: 1fr 1fr 1.25fr;
  }
  .metric-cell {
    padding: 12px 16px;
    border-inline-end: 1px solid #e2e8f0;
  }
  .metric-cell:last-child {
    border-inline-end: none;
  }
  .metric-lbl {
    font-size: ${isAr ? "12.5px" : "10.5px"};
    font-weight: 600;
    color: #64748b;
  }
  .metric-val {
    font-size: ${isAr ? "18px" : "16.5px"};
    font-weight: 700;
    margin-top: 4px;
    white-space: nowrap;
  }
  .metric-hero {
    background: #132238;
    color: #ffffff;
    border-top: 3px solid ${balancePositive ? "#e11d48" : "#10b981"};
  }
  .metric-hero .metric-lbl {
    color: #cbd5e1;
  }
  .metric-hero .metric-val {
    color: ${balancePositive ? "#fecdd3" : "#a7f3d0"};
    font-size: ${isAr ? "21px" : "19px"};
  }

  /* Statement Table Typography */
  table.data-table th {
    font-size: ${isAr ? "13.5px" : "11.5px"};
    padding: ${isAr ? "10px 12px" : "9px 11px"};
    text-align: ${isAr ? "right" : "left"};
  }
  table.data-table th.num-col {
    text-align: ${isAr ? "left" : "right"};
  }
  table.data-table td {
    font-size: ${isAr ? "13.5px" : "12.5px"};
    padding: ${isAr ? "8.5px 12px" : "7.5px 11px"};
  }
  .date-cell {
    width: 16%;
    white-space: nowrap;
    font-weight: 600;
    color: #334155;
  }
  .desc-cell {
    width: 44%;
  }
  .desc-main {
    font-weight: 600;
    color: #0f172a;
  }
  .desc-detail {
    color: #475569;
    font-weight: 400;
  }
  .type-dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin-inline-end: 7px;
    vertical-align: middle;
  }
  .dot-debt { background: #dc2626; }
  .dot-credit { background: #059669; }
  .num-cell {
    width: 20%;
    text-align: ${isAr ? "left" : "right"};
    white-space: nowrap;
    font-weight: 700;
  }
  .dash { color: #cbd5e1; font-weight: 400; }

  .last-pay {
    background: #ecfdf5;
    border: 1.5px solid #10b981;
    border-radius: 10px;
    padding: 13px 18px;
    margin-bottom: 16px;
    text-align: center;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .last-pay-none {
    background: #f8fafc;
    border-color: #cbd5e1;
    color: #475569;
    font-weight: 600;
  }
  .last-pay-label {
    font-size: ${isAr ? "13px" : "11px"};
    font-weight: 700;
    color: #047857;
  }
  .last-pay-text {
    font-size: ${isAr ? "17.5px" : "16px"};
    font-weight: 700;
    color: #064e3b;
    margin-top: 4px;
    line-height: 1.55;
  }
  .last-pay-amt {
    color: #047857;
    font-weight: 700;
    font-size: ${isAr ? "20px" : "18.5px"};
  }
  .last-pay-date {
    color: #065f46;
    font-weight: 700;
  }
  .last-pay-sub {
    font-size: ${isAr ? "12px" : "11px"};
    color: #047857;
    margin-top: 3px;
  }

  .final-balance-bar {
    margin-top: 10px;
    border-radius: 9px;
    background: #132238;
    color: #ffffff;
    padding: 12px 18px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 14px;
    border-inline-start: 4px solid ${balancePositive ? "#e11d48" : "#10b981"};
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .fb-lbl {
    font-size: ${isAr ? "14px" : "12.5px"};
    font-weight: 600;
    color: #e2e8f0;
  }
  .fb-val {
    font-size: ${isAr ? "21px" : "19px"};
    font-weight: 700;
    color: ${balancePositive ? "#fecdd3" : "#a7f3d0"};
    white-space: nowrap;
  }
  .footer {
    font-size: ${isAr ? "12px" : "10.5px"};
  }
</style>
</head>
<body>
  <div class="page-wrap">
    <div class="top-rule">
      <div class="top-rule-navy"></div>
      <div class="top-rule-gold"></div>
    </div>

    <div class="letterhead">
      <div>
        <div class="brand-kicker">${escapeHtml(hdr.kicker)}</div>
        <h1 class="shop-title">${escapeHtml(hdr.mainTitle)}</h1>
        ${hdr.subLine ? `<div class="sub-meta">${escapeHtml(hdr.subLine)}</div>` : ""}
      </div>
      <div class="meta-box">
        <span class="meta-k">${isAr ? "الفترة الزمنية" : "Dönem"}</span>
        <span class="meta-v ltr-num">${escapeHtml(rangeLabel)}</span>
        <span class="meta-k">${isAr ? "تاريخ الإصدار" : "Düzenleme"}</span>
        <span class="meta-v ltr-num">${escapeHtml(todayStr)}</span>
        <span class="meta-k">${isAr ? "عدد الحركات" : "İşlem Sayısı"}</span>
        <span class="meta-v ltr-num">${entries.length}</span>
      </div>
    </div>

    <div class="account-card">
      <div class="account-head">
        <div>
          <div class="cust-kicker">${isAr ? "اسم العميل" : "Müşteri Bilgisi"}</div>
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
        <span class="status-chip">${
          balancePositive
            ? isAr
              ? "رصيد مستحق"
              : "Açık Bakiye"
            : isAr
            ? "الحساب مسدد"
            : "Borç Yok"
        }</span>
      </div>

      <div class="metrics-strip">
        <div class="metric-cell">
          <div class="metric-lbl">${isAr ? "مجموع المشتريات في الفترة" : "Dönem Alışverişi"}</div>
          <div class="metric-val debt"><span class="ltr-num">${escapeHtml(formatWesternAmount(periodDebt))}</span></div>
        </div>
        <div class="metric-cell">
          <div class="metric-lbl">${isAr ? "مجموع الدفعات في الفترة" : "Dönem Ödemesi"}</div>
          <div class="metric-val credit"><span class="ltr-num">${escapeHtml(formatWesternAmount(periodCollection))}</span></div>
        </div>
        <div class="metric-cell metric-hero">
          <div class="metric-lbl">${escapeHtml(balanceLabel)}</div>
          <div class="metric-val"><span class="ltr-num">${escapeHtml(
            formatWesternAmount(Math.abs(customer.balance_kurus))
          )}</span></div>
        </div>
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
        ${
          entries.length > 0
            ? `<tr class="total-row">
                <td colspan="2">${isAr ? "إجمالي حركات الفترة" : "Dönem Toplamı"}</td>
                <td class="num-cell debt"><span class="ltr-num">${escapeHtml(
                  formatWesternAmount(periodDebt)
                )}</span></td>
                <td class="num-cell credit"><span class="ltr-num">${escapeHtml(
                  formatWesternAmount(periodCollection)
                )}</span></td>
              </tr>`
            : ""
        }
      </tbody>
    </table>

    <div class="final-balance-bar">
      <span class="fb-lbl">${
        isAr ? "الرصيد النهائي المتبقي على الحساب" : "Güncel Net Kalan Bakiye"
      }</span>
      <span class="fb-val ltr-num">${escapeHtml(formatWesternAmount(customer.balance_kurus))}</span>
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
 * Builds Executive HTML for the Shop Period Cash/Collection Report (Kasa & Tahsilat Raporu).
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
        <td style="text-align:right;font-weight:700;" class="ltr-num">${escapeHtml(formatWesternAmount(t.net_kurus))}</td>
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
        <td style="text-align:right;font-weight:700;" class="debt ltr-num">${escapeHtml(formatWesternAmount(c.balance_kurus))}</td>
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
        <td style="text-align:right;font-weight:700;color:#b45309;" class="ltr-num">${escapeHtml(formatWesternAmount(c.balance_kurus))}</td>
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
  ${BANKING_PDF_CSS}
  body { font-family: 'IBM Plex Sans', 'IBM Plex Sans Arabic', 'Segoe UI', sans-serif; font-size: 12.5px; }
  .pay-strip {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .pay-box {
    border: 1px solid #dce3ec;
    border-radius: 9px;
    padding: 10px 14px;
    background: #f8fafc;
  }
  .pay-lbl { font-size: 10.5px; font-weight: 600; color: #475569; }
  .pay-val { font-size: 15.5px; font-weight: 700; margin-top: 3px; color: #0f172a; white-space: nowrap; }
  .ratio-bar {
    height: 7px;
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
    <div class="top-rule">
      <div class="top-rule-navy"></div>
      <div class="top-rule-gold"></div>
    </div>

    <div class="letterhead">
      <div>
        <div class="brand-kicker">${escapeHtml(hdr.kicker)}</div>
        <h1 class="shop-title">${escapeHtml(hdr.mainTitle)}</h1>
        <div class="sub-meta">${escapeHtml(hdr.subLine || "Dönemlik Finansal Özet & Tahsilat Dağılımı")}</div>
      </div>
      <div class="meta-box">
        <span class="meta-k">Rapor Dönemi</span>
        <span class="meta-v ltr-num">${escapeHtml(periodLabel)}</span>
        <span class="meta-k">Geçerli İşlem</span>
        <span class="meta-v ltr-num">${report.entry_count}</span>
        <span class="meta-k">Düzenleme</span>
        <span class="meta-v ltr-num">${escapeHtml(todayStr)}</span>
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
            <div style="width:${cashPct}%;background:#047857;"></div>
            <div style="width:${cardPct}%;background:#1d4ed8;"></div>
            <div style="width:${transferPct}%;background:#c6923a;"></div>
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
 * Builds Executive HTML for the Shop-Wide & Customer-Ranked Statistics Report.
 */
export function buildStatisticsReportDocument(
  shopName: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[],
  shopSettings?: ShopSettings | null,
  maxRows = 20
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

  const take = <T,>(arr: T[], fallback: number) =>
    maxRows === 0 ? arr : arr.slice(0, maxRows > 0 ? maxRows : fallback);

  const topDebtors = take(
    [...customers].sort((a, b) => b.balance_kurus - a.balance_kurus),
    20
  );
  const topAllTimeDebt = take(
    [...customers].sort((a, b) => b.total_debit_kurus - a.total_debit_kurus),
    15
  );
  const topPayers = take(
    [...customers].sort((a, b) => b.total_credit_kurus - a.total_credit_kurus),
    15
  );
  const limitLabel = (n: number) => (maxRows === 0 ? `Tüm ${n} cari` : `İlk ${n} cari`);

  const renderRows = (list: CustomerBalance[]) =>
    list
      .map(
        (c, i) => `
      <tr>
        <td style="text-align:center;color:#64748b;font-weight:700;">${i + 1}</td>
        <td><strong>${escapeHtml(c.full_name)}</strong></td>
        <td style="text-align:right;font-weight:700;" class="debt ltr-num">${escapeHtml(formatWesternAmount(c.total_debit_kurus))}</td>
        <td style="text-align:right;font-weight:700;" class="credit ltr-num">${escapeHtml(formatWesternAmount(c.total_credit_kurus))}</td>
        <td style="text-align:right;font-weight:700;" class="ltr-num">${escapeHtml(formatWesternAmount(c.balance_kurus))}</td>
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
  ${BANKING_PDF_CSS}
  body { font-family: 'IBM Plex Sans', 'IBM Plex Sans Arabic', 'Segoe UI', sans-serif; font-size: 12px; }
  .kpi-val { font-size: 14.5px; }
</style>
</head>
<body>
  <div class="page-wrap">
    <div class="top-rule">
      <div class="top-rule-navy"></div>
      <div class="top-rule-gold"></div>
    </div>

    <div class="letterhead">
      <div>
        <div class="brand-kicker">${escapeHtml(hdr.kicker)}</div>
        <h1 class="shop-title">${escapeHtml(hdr.mainTitle)}</h1>
        <div class="sub-meta">${escapeHtml(hdr.subLine || "Tüm zamanlar ciro, tahsilat performansı ve müşteri sıralamaları")}</div>
      </div>
      <div class="meta-box">
        <span class="meta-k">Aktif Cari</span>
        <span class="meta-v ltr-num">${customers.length}</span>
        <span class="meta-k">Tahsilat Oranı</span>
        <span class="meta-v ltr-num">%${rate.toFixed(1)}</span>
        <span class="meta-k">Düzenleme</span>
        <span class="meta-v ltr-num">${escapeHtml(todayStr)}</span>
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

    <div class="section-hdr"><div class="section-title">1. Güncel Bakiyesi En Yüksek Müşteriler</div><div class="section-meta">${limitLabel(topDebtors.length)}</div></div>
    <table class="data-table">
      <thead><tr><th style="width:36px;text-align:center;">#</th><th style="text-align:left;">Müşteri</th><th style="text-align:right;width:21%;">Top. Borç</th><th style="text-align:right;width:21%;">Top. Tahsilat</th><th style="text-align:right;width:21%;">Güncel Bakiye</th></tr></thead>
      <tbody>${renderRows(topDebtors)}</tbody>
    </table>

    <div class="section-hdr"><div class="section-title">2. Tüm Zamanlarda En Çok Borç Verilen Müşteriler</div><div class="section-meta">${limitLabel(topAllTimeDebt.length)}</div></div>
    <table class="data-table">
      <thead><tr><th style="width:36px;text-align:center;">#</th><th style="text-align:left;">Müşteri</th><th style="text-align:right;width:21%;">Top. Borç</th><th style="text-align:right;width:21%;">Top. Tahsilat</th><th style="text-align:right;width:21%;">Güncel Bakiye</th></tr></thead>
      <tbody>${renderRows(topAllTimeDebt)}</tbody>
    </table>

    <div class="section-hdr"><div class="section-title">3. Tüm Zamanlarda En Çok Tahsilat Yapan Müşteriler</div><div class="section-meta">${limitLabel(topPayers.length)}</div></div>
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
