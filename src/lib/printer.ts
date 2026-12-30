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

const EXECUTIVE_BASE_CSS = `
  * { box-sizing: border-box; }
  body {
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Tahoma, Arial, sans-serif;
    color: #0f172a;
    margin: 0;
    background: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page-wrap { padding: 18px 22px; max-width: 840px; margin: 0 auto; }
  .ltr-num { direction: ltr; unicode-bidi: isolate; font-variant-numeric: tabular-nums; }
  .header-shell {
    border-radius: 14px;
    overflow: hidden;
    margin-bottom: 16px;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.12);
  }
  .accent-strip {
    height: 4px;
    background: linear-gradient(90deg, #f59e0b 0%, #38bdf8 50%, #10b981 100%);
  }
  .top-banner {
    background: linear-gradient(135deg, #071426 0%, #0f294a 55%, #1d4ed8 100%);
    color: #ffffff;
    padding: 16px 22px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .brand-kicker {
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 1.2px;
    color: #93c5fd;
    font-weight: 700;
    margin-bottom: 3px;
  }
  .shop-title { margin: 0; font-size: 21px; font-weight: 900; letter-spacing: -0.3px; }
  .sub-meta { font-size: 12px; color: #cbd5e1; margin-top: 3px; }
  .doc-badge {
    background: rgba(255,255,255,0.12);
    border: 1px solid rgba(255,255,255,0.22);
    border-radius: 10px;
    padding: 9px 14px;
    min-width: 175px;
  }
  .doc-badge-title { font-size: 11px; font-weight: 800; letter-spacing: 0.6px; color: #ffffff; }
  .doc-badge-period { font-size: 12.5px; font-weight: 800; color: #fde68a; margin-top: 2px; }
  .doc-badge-meta { font-size: 10px; color: #cbd5e1; margin-top: 2px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
  .kpi-card {
    border: 1px solid #e2e8f0;
    border-inline-start: 4px solid #64748b;
    border-radius: 10px;
    padding: 11px 13px;
    background: #f8fafc;
  }
  .kpi-card.primary { background: #eff6ff; border-color: #dbeafe; border-inline-start-color: #1d4ed8; }
  .kpi-card.danger { background: #fff1f2; border-color: #ffe4e6; border-inline-start-color: #e11d48; }
  .kpi-card.success { background: #ecfdf5; border-color: #d1fae5; border-inline-start-color: #059669; }
  .kpi-card.amber { background: #fffbeb; border-color: #fef3c7; border-inline-start-color: #d97706; }
  .kpi-lbl { font-size: 10px; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.4px; }
  .kpi-val { font-size: 17px; font-weight: 900; margin-top: 4px; color: #0f172a; }
  .kpi-card.primary .kpi-val { color: #1e40af; }
  .kpi-card.danger .kpi-val { color: #be123c; }
  .kpi-card.success .kpi-val { color: #047857; }
  .kpi-card.amber .kpi-val { color: #92400e; }
  .kpi-sub { font-size: 10px; color: #64748b; margin-top: 2px; font-weight: 600; }
  .section-hdr {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin: 18px 0 8px;
    padding-bottom: 5px;
    border-bottom: 2px solid #0f294a;
  }
  .section-title { font-size: 12.5px; font-weight: 900; color: #0a192f; text-transform: uppercase; letter-spacing: 0.3px; }
  .section-meta { font-size: 10.5px; color: #475569; font-weight: 700; }
  .table-card { border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  th {
    background: #0a192f;
    color: #ffffff;
    padding: 9px 11px;
    font-weight: 800;
    font-size: 11px;
    letter-spacing: 0.3px;
  }
  td {
    padding: 8.5px 11px;
    border-bottom: 1px solid #e2e8f0;
    font-size: 12.5px;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .debt { color: #be123c; }
  .credit { color: #047857; }
  .footer {
    margin-top: 16px;
    padding-top: 8px;
    border-top: 1px solid #cbd5e1;
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: #64748b;
    font-weight: 600;
  }
`;

/**
 * Builds the Executive HTML document for a Customer Statement (Turkish LTR or Arabic RTL)
 * suitable for both live in-app preview (`ReportPreviewModal`) and real PDF generation.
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

  const displayShopName = isAr
    ? ss?.shop_name_ar?.trim() || shopName || "VeresiyePro"
    : ss?.shop_name?.trim() || shopName || "VeresiyePro";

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
      const itemSummary =
        e.items && e.items.length > 0
          ? e.items.map((it) => `${it.quantity}× ${it.product_name}`).join(", ")
          : "";
      const detail = [itemSummary, cleanNote].filter(Boolean).join(" · ");

      const labelText = isAr
        ? isDebt
          ? detail
            ? `مشتريات (${detail})`
            : "مشتريات"
          : detail
          ? `دفعة (${detail})`
          : "دفعة"
        : isDebt
        ? detail
          ? `Alışveriş (${detail})`
          : "Alışveriş"
        : detail
        ? `Ödeme (${detail})`
        : "Ödeme";

      return `
        <tr>
          <td class="date-cell"><span class="ltr-num">${escapeHtml(dateStr)}</span></td>
          <td>${escapeHtml(labelText)}</td>
          <td class="num debt">${isDebt ? escapeHtml(formatWesternAmount(e.signed_amount_kurus)) : ""}</td>
          <td class="num credit">${!isDebt ? escapeHtml(formatWesternAmount(-e.signed_amount_kurus)) : ""}</td>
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
  @page { size: A4 portrait; margin: 12mm; }
  ${EXECUTIVE_BASE_CSS}
  body { direction: ${isAr ? "rtl" : "ltr"}; font-size: 13px; }
  .summary-card {
    background: #f8fafc;
    border: 1.5px solid #cbd5e1;
    border-radius: 12px;
    padding: 14px 18px;
    margin-bottom: 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
  }
  .cust-name { font-size: 19px; font-weight: 900; color: #0f172a; }
  .cust-sub { font-size: 12.5px; color: #475569; margin-top: 3px; }
  .total-pill {
    background: ${customer.balance_kurus > 0 ? "#fff1f2" : "#ecfdf5"};
    border: 2px solid ${customer.balance_kurus > 0 ? "#fda4af" : "#6ee7b7"};
    border-radius: 10px;
    padding: 10px 18px;
    text-align: center;
  }
  .total-pill-label { font-size: 11px; font-weight: 800; color: ${customer.balance_kurus > 0 ? "#9f1239" : "#065f46"}; }
  .total-pill-val { font-size: 22px; font-weight: 900; color: ${customer.balance_kurus > 0 ? "#be123c" : "#047857"}; margin-top: 2px; }
  th { text-align: ${isAr ? "right" : "left"}; }
  .date-cell { white-space: nowrap; font-weight: 700; color: #334155; }
  .num {
    text-align: ${isAr ? "left" : "right"};
    white-space: nowrap;
    font-weight: 800;
    direction: ltr;
    unicode-bidi: isolate;
    font-variant-numeric: tabular-nums;
  }
  .last-pay {
    background: #ecfdf5;
    border: 2px solid #10b981;
    border-radius: 12px;
    padding: 13px 18px;
    margin-bottom: 16px;
    text-align: center;
    page-break-inside: avoid;
  }
  .last-pay-none { background: #f1f5f9; border-color: #94a3b8; color: #334155; font-weight: 700; }
  .last-pay-label { font-size: 12px; font-weight: 800; color: #047857; letter-spacing: 0.04em; }
  .last-pay-text { font-size: 18px; font-weight: 800; color: #064e3b; margin-top: 4px; line-height: 1.5; }
  .last-pay-amt { color: #047857; font-weight: 900; font-size: 21px; }
  .last-pay-date { color: #065f46; font-weight: 900; }
  .last-pay-sub { font-size: 11.5px; color: #047857; margin-top: 4px; }
  .bottom-totals {
    margin-top: 14px;
    padding: 13px 18px;
    border-radius: 12px;
    background: #f1f5f9;
    border: 1px solid #cbd5e1;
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
  <div class="page-wrap">
    <div class="header-shell">
      <div class="accent-strip"></div>
      <div class="top-banner">
        <div>
          <div class="brand-kicker">${isAr ? "كشف حساب عميل" : "MÜŞTERİ HESAP EKSTRESİ"}</div>
          <h1 class="shop-title">${escapeHtml(displayShopName)}</h1>
          <div class="sub-meta">${[ss?.phone, ss?.address].filter((x): x is string => Boolean(x)).map(escapeHtml).join(" · ") || (isAr ? "كشف حساب" : "Veresiye Hesap Özeti")}</div>
        </div>
        <div class="doc-badge">
          <div class="doc-badge-title">${isAr ? "الفترة" : "DÖNEM ARALIĞI"}</div>
          <div class="doc-badge-period ltr-num">${escapeHtml(rangeLabel)}</div>
          <div class="doc-badge-meta">${isAr ? "التاريخ" : "Düzenleme"}: <span class="ltr-num">${escapeHtml(todayStr)}</span></div>
        </div>
      </div>
    </div>

    <div class="summary-card">
      <div>
        <div class="cust-name">${escapeHtml(customer.full_name)}</div>
        <div class="cust-sub">${
          [customer.nickname, customer.phone ? `<span class="ltr-num">${escapeHtml(customer.phone)}</span>` : ""]
            .filter(Boolean)
            .join(" · ")
        }</div>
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
        <div class="total-pill-val ltr-num">${escapeHtml(formatWesternAmount(Math.abs(customer.balance_kurus)))}</div>
      </div>
    </div>

    ${lastPayHtml}

    <div class="table-card">
      <table>
        <thead>
          <tr>
            <th>${isAr ? "التاريخ" : "Tarih"}</th>
            <th>${isAr ? "البيان" : "Açıklama"}</th>
            <th class="num">${isAr ? "مشتريات (دين)" : "Alışveriş (Borç)"}</th>
            <th class="num">${isAr ? "دفعة" : "Ödeme (Tahsilat)"}</th>
          </tr>
        </thead>
        <tbody>
          ${
            rowsHtml ||
            `<tr><td colspan="4" style="text-align:center;color:#64748b;padding:22px;">${
              isAr ? "لا توجد حركات في هذه الفترة" : "Seçilen tarih aralığında kayıt yok"
            }</td></tr>`
          }
        </tbody>
      </table>
    </div>

    <div class="bottom-totals">
      <span>${isAr ? "مجموع المشتريات" : "Dönem Alışverişi"}: <strong class="debt ltr-num">${escapeHtml(formatWesternAmount(periodDebt))}</strong></span>
      <span>${isAr ? "مجموع الدفعات" : "Dönem Ödemesi"}: <strong class="credit ltr-num">${escapeHtml(formatWesternAmount(periodCollection))}</strong></span>
      <span>${isAr ? "المتبقي" : "Güncel Bakiye"}: <strong class="ltr-num">${escapeHtml(formatWesternAmount(customer.balance_kurus))}</strong></span>
    </div>

    <div class="footer">
      <span>${escapeHtml(displayShopName)}</span>
      <span class="ltr-num">${entries.length} ${isAr ? "حركة" : "kayıt"} · ${escapeHtml(todayStr)}</span>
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
  const displayShop = shopSettings?.shop_name?.trim() || shopName || "VeresiyePro";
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
        <td style="text-align:center;">${t.tx_count}</td>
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
        <td>${i + 1}</td>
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
        <td>${i + 1}</td>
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
  @page { size: A4 portrait; margin: 12mm; }
  ${EXECUTIVE_BASE_CSS}
  .pay-strip {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }
  .pay-box {
    border: 1px solid #cbd5e1;
    border-radius: 10px;
    padding: 10px 14px;
    background: #f8fafc;
  }
  .pay-lbl { font-size: 10.5px; font-weight: 700; color: #475569; }
  .pay-val { font-size: 16px; font-weight: 900; margin-top: 3px; color: #0f172a; }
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
          <div class="brand-kicker">VERESİYEPRO KASA & TAHSİLAT RAPORU</div>
          <h1 class="shop-title">${escapeHtml(displayShop)}</h1>
          <div class="sub-meta">${[shopSettings?.phone, shopSettings?.address].filter((x): x is string => Boolean(x)).map(escapeHtml).join(" · ") || "Dönemlik Finansal Özet"}</div>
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
        <div class="kpi-sub">Kasa + Kart + Havale</div>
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
          <div class="table-card">
            <table>
              <thead><tr><th>Ay</th><th style="text-align:center;">İşlem</th><th style="text-align:right;">Veresiye</th><th style="text-align:right;">Tahsilat</th><th style="text-align:right;">Net Değişim</th></tr></thead>
              <tbody>${trendRows}</tbody>
            </table>
          </div>`
        : ""
    }

    <div class="two-col">
      <div>
        <div class="section-hdr"><div class="section-title">En Yüksek Borçlular</div><div class="section-meta">${report.top_debtors.length} cari</div></div>
        <div class="table-card">
          <table>
            <thead><tr><th style="width:28px;">#</th><th>Müşteri</th><th style="text-align:right;">Bakiye</th></tr></thead>
            <tbody>${debtorRows || `<tr><td colspan="3" style="text-align:center;color:#64748b;">Borçlu müşteri yok</td></tr>`}</tbody>
          </table>
        </div>
      </div>
      <div>
        <div class="section-hdr"><div class="section-title">Hareketsizler (${inactiveDays}+ Gün)</div><div class="section-meta">${report.inactive_debtors.length} cari</div></div>
        <div class="table-card">
          <table>
            <thead><tr><th style="width:28px;">#</th><th>Müşteri</th><th style="text-align:right;">Bakiye</th></tr></thead>
            <tbody>${inactiveRows || `<tr><td colspan="3" style="text-align:center;color:#64748b;">Hareketsiz borçlu yok</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="footer">
      <span>VeresiyePro Kasa &amp; Tahsilat Raporu · ${escapeHtml(displayShop)}</span>
      <span class="ltr-num">Düzenleme: ${escapeHtml(todayStr)}</span>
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
  shopSettings?: ShopSettings | null
): ReportDocumentPayload {
  const todayStr = formatWesternDateOnly(new Date().toISOString());
  const displayShop = shopSettings?.shop_name?.trim() || shopName || "VeresiyePro";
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
  @page { size: A4 portrait; margin: 12mm; }
  ${EXECUTIVE_BASE_CSS}
</style>
</head>
<body>
  <div class="page-wrap">
    <div class="header-shell">
      <div class="accent-strip"></div>
      <div class="top-banner">
        <div>
          <div class="brand-kicker">VERESİYEPRO İSTATİSTİK &amp; ANALİZ RAPORU</div>
          <h1 class="shop-title">${escapeHtml(displayShop)}</h1>
          <div class="sub-meta">Tüm zamanlar ciro, tahsilat performansı ve müşteri sıralamaları</div>
        </div>
        <div class="doc-badge">
          <div class="doc-badge-title">GENEL ANALİZ</div>
          <div class="doc-badge-period">${customers.length} AKTİF CARİ</div>
          <div class="doc-badge-meta">Tarih: ${escapeHtml(todayStr)}</div>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card danger"><div class="kpi-lbl">Tüm Zamanlar Borç</div><div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(allTimeDebt))}</div></div>
      <div class="kpi-card success"><div class="kpi-lbl">Tüm Zamanlar Tahsilat</div><div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(allTimeCollection))}</div></div>
      <div class="kpi-card primary"><div class="kpi-lbl">Güncel Net Alacak</div><div class="kpi-val ltr-num">${escapeHtml(formatWesternAmount(totalReceivables))}</div></div>
      <div class="kpi-card amber"><div class="kpi-lbl">Tahsilat Oranı</div><div class="kpi-val ltr-num">%${rate.toFixed(1)}</div></div>
    </div>

    <div class="section-hdr"><div class="section-title">1. Güncel Bakiyesi En Yüksek 20 Müşteri</div></div>
    <div class="table-card"><table><thead><tr><th style="width:32px;">#</th><th>Müşteri</th><th style="text-align:right;">Top. Borç</th><th style="text-align:right;">Top. Tahsilat</th><th style="text-align:right;">Güncel Bakiye</th></tr></thead><tbody>${renderRows(topDebtors)}</tbody></table></div>

    <div class="section-hdr"><div class="section-title">2. Tüm Zamanlarda En Çok Borç Verilen 15 Müşteri</div></div>
    <div class="table-card"><table><thead><tr><th style="width:32px;">#</th><th>Müşteri</th><th style="text-align:right;">Top. Borç</th><th style="text-align:right;">Top. Tahsilat</th><th style="text-align:right;">Güncel Bakiye</th></tr></thead><tbody>${renderRows(topAllTimeDebt)}</tbody></table></div>

    <div class="section-hdr"><div class="section-title">3. Tüm Zamanlarda En Çok Tahsilat Yapan 15 Müşteri</div></div>
    <div class="table-card"><table><thead><tr><th style="width:32px;">#</th><th>Müşteri</th><th style="text-align:right;">Top. Borç</th><th style="text-align:right;">Top. Tahsilat</th><th style="text-align:right;">Güncel Bakiye</th></tr></thead><tbody>${renderRows(topPayers)}</tbody></table></div>

    <div class="footer">
      <span>VeresiyePro İstatistik Raporu · ${escapeHtml(displayShop)}</span>
      <span class="ltr-num">${escapeHtml(todayStr)}</span>
    </div>
  </div>
</body>
</html>`;

  return {
    html,
    filename: `VeresiyePro_Istatistikler_${todayStr}`,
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
