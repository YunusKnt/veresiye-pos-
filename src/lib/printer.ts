import { formatDateTR, formatKurusToTL } from "./format";
import type { CustomerBalance, LedgerEntryRecord } from "../types/domain";

export type PrintLayoutMode = "thermal_58" | "thermal_80" | "a4";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Opens a clean print dialog formatted for 58mm thermal POS, 80mm thermal POS, or standard A4 PDF/print.
 */
export function printCustomerStatement(
  shopName: string,
  customer: CustomerBalance,
  entries: LedgerEntryRecord[],
  mode: PrintLayoutMode
): void {
  const isThermal = mode === "thermal_58" || mode === "thermal_80";
  const pageWidth = mode === "thermal_58" ? "58mm" : mode === "thermal_80" ? "80mm" : "210mm";
  const today = formatDateTR(new Date().toISOString());

  const rowsHtml = entries
    .map(
      (e) => `
      <tr class="${e.is_voided ? "voided" : ""}">
        <td>${escapeHtml(formatDateTR(e.created_at))}</td>
        <td>${escapeHtml(e.entry_type.toUpperCase())}${e.note ? ` — ${escapeHtml(e.note)}` : ""}</td>
        <td class="num">${e.signed_amount_kurus > 0 ? "+" : ""}${escapeHtml(
          formatKurusToTL(e.signed_amount_kurus)
        )}</td>
      </tr>`
    )
    .join("");

  const html = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(customer.full_name)} — Hesap Ekstresi</title>
<style>
  @page { size: ${isThermal ? `${pageWidth} auto` : "A4 portrait"}; margin: ${isThermal ? "3mm" : "14mm"}; }
  body {
    font-family: ${isThermal ? "'Consolas', 'Courier New', monospace" : "'Segoe UI', Arial, sans-serif"};
    font-size: ${mode === "thermal_58" ? "10px" : mode === "thermal_80" ? "11.5px" : "12.5px"};
    color: #111;
    margin: 0;
  }
  .header { text-align: ${isThermal ? "center" : "left"}; border-bottom: 1px dashed #333; padding-bottom: 8px; margin-bottom: 10px; }
  .header h1 { margin: 0; font-size: ${isThermal ? "14px" : "20px"}; }
  .meta { font-size: ${isThermal ? "10px" : "12px"}; color: #444; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { padding: ${isThermal ? "3px 2px" : "6px 8px"}; border-bottom: 1px solid #ddd; text-align: left; vertical-align: top; }
  th { font-weight: 700; border-bottom: 1px solid #333; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .voided { text-decoration: line-through; color: #777; }
  .total-box { margin-top: 12px; padding-top: 8px; border-top: 2px solid #111; display: flex; justify-content: space-between; font-weight: 700; font-size: ${isThermal ? "13px" : "15px"}; }
  .footer { margin-top: 16px; text-align: center; font-size: 10px; color: #666; }
</style>
</head>
<body>
  <div class="header">
    <h1>${escapeHtml(shopName)}</h1>
    <div class="meta">Müşteri Hesap Ekstresi · ${escapeHtml(today)}</div>
    <div class="meta"><strong>${escapeHtml(customer.full_name)}</strong>${
      customer.nickname ? ` (${escapeHtml(customer.nickname)})` : ""
    }${customer.phone ? ` · ${escapeHtml(customer.phone)}` : ""}</div>
  </div>
  <table>
    <thead>
      <tr><th>Tarih</th><th>İşlem / Açıklama</th><th class="num">Tutar</th></tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="3">Hareket kaydı yok</td></tr>'}</tbody>
  </table>
  <div class="total-box">
    <span>GÜNCEL BAKİYE</span>
    <span class="num">${escapeHtml(formatKurusToTL(customer.balance_kurus))}</span>
  </div>
  <div class="footer">VeresiyePro ile oluşturuldu</div>
</body>
</html>`;

  // Tauri/WebView2 does not open window.open() popups, so print from a hidden iframe instead.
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
