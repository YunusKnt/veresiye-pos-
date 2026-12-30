import ExcelJS from "exceljs";
import { api } from "./api";
import { formatDateTR, formatKurusToTL } from "./format";
import type {
  CustomerBalance,
  DashboardSummary,
  LedgerEntryRecord,
  PeriodReport,
} from "../types/domain";

const FONT_NAME = "Trebuchet MS";

const COLORS = {
  midnight: "FF0A192F",
  navyMid: "FF16325B",
  skyAccent: "FF0284C7",
  brand: "FF1D4ED8",
  slateDark: "FF0F172A",
  slateText: "FF334155",
  slateMuted: "FF64748B",
  borderLight: "FFE2E8F0",
  borderMed: "FFCBD5E1",
  zebra: "FFF8FAFC",
  white: "FFFFFFFF",
  emeraldDark: "FF047857",
  emeraldBg: "FFECFDF5",
  amberDark: "FFB45309",
  amberBg: "FFFFFBEB",
  roseDark: "FFBE123C",
  roseBg: "FFFFF1F2",
  blueBg: "FFEFF6FF",
  blueText: "FF1E40AF",
  totalBg: "FFE2E8F0",
};

const TL_FORMAT = '#,##0.00 "₺";-#,##0.00 "₺";"-"';
const PCT_FORMAT = '0.0"%"';

const GENERIC_SHOP_NAMES = new Set([
  "",
  "veresiyepro",
  "veresiyepro market",
  "varsayilan market",
  "varsayılan market",
]);

function cleanShopLabel(shopName: string, fallback: string): string {
  const t = (shopName ?? "").trim();
  return GENERIC_SHOP_NAMES.has(t.toLowerCase()) ? fallback : t;
}

function timestampSuffix(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function safeSlug(input: string): string {
  return input.replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ]+/g, "_").replace(/^_+|_+$/g, "") || "Rapor";
}

function bufferToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function applyThinBorders(cell: ExcelJS.Cell, color = COLORS.borderLight) {
  cell.border = {
    top: { style: "thin", color: { argb: color } },
    left: { style: "thin", color: { argb: color } },
    bottom: { style: "thin", color: { argb: color } },
    right: { style: "thin", color: { argb: color } },
  };
}

function styleExecutiveBanner(
  sheet: ExcelJS.Worksheet,
  lastColLetter: string,
  title: string,
  subtitle: string,
  accentHex = COLORS.skyAccent
) {
  sheet.mergeCells(`A1:${lastColLetter}1`);
  const titleCell = sheet.getCell("A1");
  titleCell.value = title;
  titleCell.font = { name: FONT_NAME, size: 15, bold: true, color: { argb: COLORS.white } };
  titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.midnight } };
  titleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  sheet.getRow(1).height = 38;

  sheet.mergeCells(`A2:${lastColLetter}2`);
  const subCell = sheet.getCell("A2");
  subCell.value = subtitle;
  subCell.font = { name: FONT_NAME, size: 9.5, color: { argb: "FFCBD5E1" } };
  subCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.navyMid } };
  subCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  sheet.getRow(2).height = 24;

  sheet.mergeCells(`A3:${lastColLetter}3`);
  const barCell = sheet.getCell("A3");
  barCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: accentHex } };
  sheet.getRow(3).height = 4;

  sheet.getRow(4).height = 10;
}

function styleTableHeaderRow(row: ExcelJS.Row) {
  row.height = 30;
  row.eachCell((cell) => {
    cell.font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.white } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.midnight } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    applyThinBorders(cell, COLORS.navyMid);
  });
}

function cleanEntryDescription(e: LedgerEntryRecord): string {
  const cleanNote = (e.note || "")
    .replace("[DÜZENLENDİ]", "")
    .replace("[DUZENLENDI]", "")
    .replace("Borç Dekontu", "")
    .replace("Tahsilat", "")
    .replace(/^—\s*/, "")
    .trim();
  const items = (e.items || []).map((it) => `${it.quantity}× ${it.product_name}`).join(", ");
  const joined = [items, cleanNote].filter(Boolean).join(" · ");
  if (joined) return joined;
  return e.signed_amount_kurus > 0 ? "Alışveriş" : "Ödeme";
}

function entryTypeLabel(type: string): string {
  switch (type) {
    case "borc":
      return "Borç";
    case "tahsilat":
      return "Tahsilat";
    case "devir":
      return "Devir";
    case "yuvarlama":
      return "Yuvarlama";
    case "iptal":
      return "İptal";
    default:
      return type;
  }
}

function paymentMethodLabel(method: string | null): string {
  switch (method) {
    case "nakit":
      return "Nakit";
    case "kart":
      return "Kredi Kartı";
    case "havale":
      return "Havale / EFT";
    default:
      return "—";
  }
}

function formatMonthTR(ym: string): string {
  const [y, m] = ym.split("-");
  const names = [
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
  return names[idx] ? `${names[idx]} ${y}` : ym;
}

/**
 * Saves a sample UTF-8 BOM semicolon-delimited CSV template directly to Downloads.
 */
export async function downloadSampleImportTemplate(): Promise<string> {
  const lines = [
    "Adı Soyadı;Lakap;Telefon;Adres;Bakiye;Not",
    "Ahmet Yılmaz;Köşedeki Ahmet Abi;05321112233;Güneş Apt. 3. Kat;1.250,50;Ay başı öder",
    "Ayşe Demir;;05334445566;Çınar Sok. No:4;420,00;Ekmek ve süt",
    "Mehmet Çetin;Berber Mehmet;05427778899;Meydan Cd.;85,25;",
  ];
  const bom = "\uFEFF";
  return api.saveTextDownload(
    "VeresiyePro_Sablonlar",
    "veresiye_ornek_sablon.csv",
    bom + lines.join("\r\n")
  );
}

/**
 * Müşteri Hesap Ekstresi — Kurumsal Excel (.xlsx) çıktısı (exceljs).
 * Renkli başlık bandı, ayrı kırmızı Borç / yeşil Tahsilat sütunları,
 * otomatik genişlikler, canlı TOPLA formülü ve baskı ayarı içerir.
 */
export async function exportCustomerStatementXlsx(
  shopName: string,
  customer: CustomerBalance,
  entries: LedgerEntryRecord[],
  openImmediately = true
): Promise<string> {
  const activeEntries = entries.filter((e) => !e.is_voided && e.entry_type !== "iptal");
  const titleShop = cleanShopLabel(shopName, "MÜŞTERİ HESAP EKSTRESİ");
  const generatedStr = new Date().toLocaleString("tr-TR");

  const wb = new ExcelJS.Workbook();
  wb.creator = "VeresiyePro";
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  const ws = wb.addWorksheet("Hesap Ekstresi", {
    views: [{ state: "frozen", ySplit: 5, showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: "portrait",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  ws.columns = [
    { width: 15 }, // A Tarih
    { width: 14 }, // B İşlem Türü
    { width: 15 }, // C Ödeme
    { width: 38 }, // D Açıklama
    { width: 19 }, // E Borç (₺)
    { width: 19 }, // F Tahsilat (₺)
  ];

  styleExecutiveBanner(
    ws,
    "F",
    `${titleShop}  —  ${customer.full_name}`,
    `MÜŞTERİ: ${customer.full_name}${customer.phone ? `   •   TEL: ${customer.phone}` : ""}   •   GÜNCEL BAKİYE: ${formatKurusToTL(customer.balance_kurus)}   •   DÜZENLEME: ${generatedStr}`,
    COLORS.brand
  );

  const headRow = ws.getRow(5);
  headRow.values = ["TARİH", "İŞLEM TÜRÜ", "ÖDEME", "AÇIKLAMA", "BORÇ (₺)", "TAHSİLAT (₺)"];
  styleTableHeaderRow(headRow);

  const startRow = 6;
  let totalDebtTL = 0;
  let totalCollTL = 0;

  if (activeEntries.length === 0) {
    ws.mergeCells("A6:F6");
    const r = ws.getRow(6);
    r.getCell(1).value = "Bu müşteri için geçerli hareket bulunmamaktadır.";
    r.getCell(1).font = { name: FONT_NAME, size: 10, italic: true, color: { argb: COLORS.slateMuted } };
    r.getCell(1).alignment = { vertical: "middle", horizontal: "center" };
    r.height = 28;
  } else {
    activeEntries.forEach((e, idx) => {
      const rowNum = startRow + idx;
      const row = ws.getRow(rowNum);
      row.height = 24;
      const isZebra = idx % 2 === 1;
      const isDebt = e.signed_amount_kurus > 0;
      const debtTL = isDebt ? Number((e.signed_amount_kurus / 100).toFixed(2)) : null;
      const collTL = !isDebt ? Number((-e.signed_amount_kurus / 100).toFixed(2)) : null;
      if (debtTL) totalDebtTL += debtTL;
      if (collTL) totalCollTL += collTL;

      row.getCell(1).value = formatDateTR(e.created_at);
      row.getCell(2).value = entryTypeLabel(e.entry_type);
      row.getCell(3).value = paymentMethodLabel(e.payment_method);
      row.getCell(4).value = cleanEntryDescription(e);
      row.getCell(5).value = debtTL;
      row.getCell(6).value = collTL;

      row.eachCell({ includeEmpty: true }, (cell, col) => {
        if (col > 6) return;
        cell.font = { name: FONT_NAME, size: 10, color: { argb: COLORS.slateText } };
        if (isZebra) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
        }
        applyThinBorders(cell);
      });

      row.getCell(1).alignment = { vertical: "middle", horizontal: "center" };
      row.getCell(1).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.slateDark } };
      row.getCell(2).alignment = { vertical: "middle", horizontal: "center" };
      row.getCell(2).font = {
        name: FONT_NAME,
        size: 9.5,
        bold: true,
        color: { argb: isDebt ? COLORS.roseDark : COLORS.emeraldDark },
      };
      row.getCell(3).alignment = { vertical: "middle", horizontal: "center" };
      row.getCell(4).alignment = { vertical: "middle", horizontal: "left", wrapText: true };

      const cDebt = row.getCell(5);
      cDebt.numFmt = TL_FORMAT;
      cDebt.alignment = { vertical: "middle", horizontal: "right" };
      if (debtTL) {
        cDebt.font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.roseDark } };
      }

      const cColl = row.getCell(6);
      cColl.numFmt = TL_FORMAT;
      cColl.alignment = { vertical: "middle", horizontal: "right" };
      if (collTL) {
        cColl.font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.emeraldDark } };
      }
    });
  }

  const endRow = startRow + Math.max(activeEntries.length, 1) - 1;
  const totalRowNum = endRow + 1;
  const totalRow = ws.getRow(totalRowNum);
  totalRow.height = 30;
  ws.mergeCells(`A${totalRowNum}:D${totalRowNum}`);
  totalRow.getCell(1).value = `GENEL TOPLAM (${activeEntries.length} KAYIT)`;
  totalRow.getCell(5).value =
    activeEntries.length > 0
      ? { formula: `SUM(E${startRow}:E${endRow})`, result: Number(totalDebtTL.toFixed(2)) }
      : 0;
  totalRow.getCell(6).value =
    activeEntries.length > 0
      ? { formula: `SUM(F${startRow}:F${endRow})`, result: Number(totalCollTL.toFixed(2)) }
      : 0;

  for (let col = 1; col <= 6; col++) {
    const cell = totalRow.getCell(col);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.totalBg } };
    cell.border = {
      top: { style: "medium", color: { argb: COLORS.midnight } },
      bottom: { style: "medium", color: { argb: COLORS.midnight } },
      left: { style: "thin", color: { argb: COLORS.borderMed } },
      right: { style: "thin", color: { argb: COLORS.borderMed } },
    };
  }
  totalRow.getCell(1).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.midnight } };
  totalRow.getCell(1).alignment = { vertical: "middle", horizontal: "right" };
  totalRow.getCell(5).numFmt = TL_FORMAT;
  totalRow.getCell(5).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.roseDark } };
  totalRow.getCell(5).alignment = { vertical: "middle", horizontal: "right" };
  totalRow.getCell(6).numFmt = TL_FORMAT;
  totalRow.getCell(6).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.emeraldDark } };
  totalRow.getCell(6).alignment = { vertical: "middle", horizontal: "right" };

  // Net Current Balance Highlight Row
  const balRowNum = totalRowNum + 2;
  const balRow = ws.getRow(balRowNum);
  balRow.height = 32;
  ws.mergeCells(`A${balRowNum}:D${balRowNum}`);
  ws.mergeCells(`E${balRowNum}:F${balRowNum}`);
  balRow.getCell(1).value =
    customer.balance_kurus < 0 ? "MÜŞTERİNİN ALACAĞI" : "GÜNCEL KALAN BORÇ BAKİYESİ";
  balRow.getCell(1).font = { name: FONT_NAME, size: 11, bold: true, color: { argb: COLORS.white } };
  balRow.getCell(1).alignment = { vertical: "middle", horizontal: "right" };
  balRow.getCell(5).value = Number((customer.balance_kurus / 100).toFixed(2));
  balRow.getCell(5).numFmt = TL_FORMAT;
  balRow.getCell(5).font = { name: FONT_NAME, size: 13, bold: true, color: { argb: COLORS.white } };
  balRow.getCell(5).alignment = { vertical: "middle", horizontal: "right" };
  const balBg = customer.balance_kurus > 0 ? COLORS.roseDark : COLORS.emeraldDark;
  for (let col = 1; col <= 6; col++) {
    balRow.getCell(col).fill = { type: "pattern", pattern: "solid", fgColor: { argb: balBg } };
  }

  const buf = await wb.xlsx.writeBuffer();
  const base64 = bufferToBase64(buf);
  return api.saveExcelAndOpen(
    `Ekstre_${safeSlug(customer.full_name)}_${timestampSuffix()}.xlsx`,
    base64,
    {
      openImmediately,
      archiveType: "customer_excel",
      archiveTitle: `Excel Ekstre — ${customer.full_name}`,
    }
  );
}

/**
 * Dönem Kasa, Tahsilat ve Cari Raporu — Kurumsal Çok Sekmeli Excel (.xlsx).
 */
export async function exportPeriodReportXlsx(
  shopName: string,
  report: PeriodReport,
  openImmediately = false
): Promise<string> {
  const titleShop = cleanShopLabel(shopName, "KASA & TAHSİLAT RAPORU");
  const generatedStr = new Date().toLocaleString("tr-TR");
  const periodLabel = `${formatDateTR(report.start_date)} – ${formatDateTR(report.end_date)}`;

  const wb = new ExcelJS.Workbook();
  wb.creator = "VeresiyePro";
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  // Sheet 1: Dönem Özeti & Aylık Trend
  const wsSum = wb.addWorksheet("DÖNEM ÖZETİ", {
    views: [{ showGridLines: true }],
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  wsSum.columns = [
    { width: 32 },
    { width: 22 },
    { width: 20 },
    { width: 20 },
    { width: 20 },
  ];
  styleExecutiveBanner(
    wsSum,
    "E",
    `${titleShop}  —  KASA & TAHSİLAT RAPORU`,
    `DÖNEM: ${periodLabel}   •   GEÇERLİ İŞLEM: ${report.entry_count}   •   DÜZENLEME: ${generatedStr}`,
    COLORS.brand
  );

  const sumHead = wsSum.getRow(5);
  sumHead.values = ["FİNANSAL GÖSTERGE", "TUTAR / DEĞER", "", "", ""];
  wsSum.mergeCells("B5:E5");
  styleTableHeaderRow(sumHead);

  const kpiItems: Array<{ label: string; value: number; fmt: string; color: string; bg?: string }> = [
    { label: "Dönem Veresiye (Toplam Borç)", value: report.total_debt_kurus / 100, fmt: TL_FORMAT, color: COLORS.roseDark, bg: COLORS.roseBg },
    { label: "Toplam Tahsilat", value: report.total_collection_kurus / 100, fmt: TL_FORMAT, color: COLORS.emeraldDark, bg: COLORS.emeraldBg },
    { label: "  • Nakit Tahsilat", value: report.cash_collection_kurus / 100, fmt: TL_FORMAT, color: COLORS.slateText },
    { label: "  • Kredi Kartı Tahsilat", value: report.card_collection_kurus / 100, fmt: TL_FORMAT, color: COLORS.slateText },
    { label: "  • Havale / EFT Tahsilat", value: report.transfer_collection_kurus / 100, fmt: TL_FORMAT, color: COLORS.slateText },
    { label: "Net Alacak Değişimi (Borç − Tahsilat)", value: report.net_change_kurus / 100, fmt: TL_FORMAT, color: COLORS.blueText, bg: COLORS.blueBg },
    { label: "Dönem Tahsilat Oranı", value: report.collection_rate_pct, fmt: PCT_FORMAT, color: COLORS.amberDark, bg: COLORS.amberBg },
    { label: "Geçerli İşlem Sayısı", value: report.entry_count, fmt: "#,##0", color: COLORS.slateDark },
  ];

  kpiItems.forEach((it, idx) => {
    const rNum = 6 + idx;
    const r = wsSum.getRow(rNum);
    r.height = 26;
    wsSum.mergeCells(`B${rNum}:E${rNum}`);
    r.getCell(1).value = it.label;
    r.getCell(1).font = { name: FONT_NAME, size: 10.5, bold: Boolean(it.bg), color: { argb: COLORS.slateDark } };
    r.getCell(1).alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    r.getCell(2).value = Number(it.value.toFixed(2));
    r.getCell(2).numFmt = it.fmt;
    r.getCell(2).font = { name: FONT_NAME, size: 11, bold: true, color: { argb: it.color } };
    r.getCell(2).alignment = { vertical: "middle", horizontal: "right" };
    for (let c = 1; c <= 5; c++) {
      if (it.bg) {
        r.getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: it.bg } };
      }
      applyThinBorders(r.getCell(c));
    }
  });

  if (report.monthly_trend.length > 0) {
    const tHeadNum = 16;
    const tHead = wsSum.getRow(tHeadNum);
    tHead.values = ["AY / DÖNEM", "İŞLEM", "VERESİYE (₺)", "TAHSİLAT (₺)", "NET DEĞİŞİM (₺)"];
    styleTableHeaderRow(tHead);

    report.monthly_trend.forEach((t, idx) => {
      const rNum = tHeadNum + 1 + idx;
      const r = wsSum.getRow(rNum);
      r.height = 24;
      r.getCell(1).value = formatMonthTR(t.month_key);
      r.getCell(2).value = t.tx_count;
      r.getCell(3).value = Number((t.debt_kurus / 100).toFixed(2));
      r.getCell(4).value = Number((t.collection_kurus / 100).toFixed(2));
      r.getCell(5).value = Number((t.net_kurus / 100).toFixed(2));

      r.eachCell((cell, col) => {
        cell.font = { name: FONT_NAME, size: 10, color: { argb: COLORS.slateText } };
        if (idx % 2 === 1) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
        }
        applyThinBorders(cell);
        if (col === 2) cell.alignment = { vertical: "middle", horizontal: "center" };
        if (col >= 3) {
          cell.numFmt = TL_FORMAT;
          cell.alignment = { vertical: "middle", horizontal: "right" };
        }
      });
      r.getCell(1).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.slateDark } };
      r.getCell(3).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.roseDark } };
      r.getCell(4).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.emeraldDark } };
      r.getCell(5).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.slateDark } };
    });
  }

  // Helper for Debtor Sheets
  const addDebtorSheet = (
    sheetName: string,
    bannerTitle: string,
    list: CustomerBalance[],
    dateColTitle: string,
    getDate: (c: CustomerBalance) => string
  ) => {
    const ws = wb.addWorksheet(sheetName, {
      views: [{ state: "frozen", ySplit: 5, showGridLines: true }],
      pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });
    ws.columns = [
      { width: 7 },
      { width: 32 },
      { width: 20 },
      { width: 17 },
      { width: 20 },
      { width: 16 },
    ];
    styleExecutiveBanner(ws, "F", bannerTitle, `${titleShop}   •   ${periodLabel}   •   ${list.length} CARİ`);
    const hr = ws.getRow(5);
    hr.values = ["#", "MÜŞTERİ", "LAKAP", "TELEFON", "GÜNCEL BAKİYE (₺)", dateColTitle];
    styleTableHeaderRow(hr);

    list.forEach((c, idx) => {
      const r = ws.getRow(6 + idx);
      r.height = 24;
      r.values = [
        idx + 1,
        c.full_name,
        c.nickname || "—",
        c.phone || "—",
        Number((c.balance_kurus / 100).toFixed(2)),
        getDate(c),
      ];
      r.eachCell((cell, col) => {
        cell.font = { name: FONT_NAME, size: 10, color: { argb: COLORS.slateText } };
        if (idx % 2 === 1) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
        }
        applyThinBorders(cell);
        if (col === 1 || col === 6) cell.alignment = { vertical: "middle", horizontal: "center" };
      });
      r.getCell(2).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.slateDark } };
      r.getCell(5).numFmt = TL_FORMAT;
      r.getCell(5).alignment = { vertical: "middle", horizontal: "right" };
      r.getCell(5).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.roseDark } };
    });

    if (list.length > 0) {
      const tNum = 6 + list.length;
      const tr = ws.getRow(tNum);
      tr.height = 28;
      ws.mergeCells(`A${tNum}:D${tNum}`);
      tr.getCell(1).value = `TOPLAM (${list.length} MÜŞTERİ)`;
      tr.getCell(1).alignment = { vertical: "middle", horizontal: "right" };
      tr.getCell(1).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.midnight } };
      tr.getCell(5).value = {
        formula: `SUM(E6:E${tNum - 1})`,
        result: Number((list.reduce((s, c) => s + c.balance_kurus, 0) / 100).toFixed(2)),
      };
      tr.getCell(5).numFmt = TL_FORMAT;
      tr.getCell(5).alignment = { vertical: "middle", horizontal: "right" };
      tr.getCell(5).font = { name: FONT_NAME, size: 11, bold: true, color: { argb: COLORS.roseDark } };
      for (let col = 1; col <= 6; col++) {
        tr.getCell(col).fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.totalBg } };
        applyThinBorders(tr.getCell(col), COLORS.borderMed);
      }
    }
  };

  addDebtorSheet(
    "EN BORÇLULAR",
    "EN YÜKSEK BORÇLU MÜŞTERİLER",
    report.top_debtors,
    "SON İŞLEM",
    (c) => formatDateTR(c.last_tx_at)
  );
  addDebtorSheet(
    "HAREKETSİZLER",
    "HAREKETSİZ BORÇLU MÜŞTERİLER",
    report.inactive_debtors,
    "SON ÖDEME",
    (c) => formatDateTR(c.last_payment_at)
  );

  const buf = await wb.xlsx.writeBuffer();
  const base64 = bufferToBase64(buf);
  return api.saveExcelAndOpen(
    `Kasa_Raporu_${report.start_date}_${report.end_date}_${timestampSuffix()}.xlsx`,
    base64,
    {
      openImmediately,
      archiveType: "period_excel",
      archiveTitle: `Kasa Raporu (${periodLabel})`,
    }
  );
}

/**
 * Genel İstatistikler & Tüm Müşteri Sıralaması — Kurumsal Excel (.xlsx).
 */
export async function exportStatisticsXlsx(
  shopName: string,
  summary: DashboardSummary | null,
  customers: CustomerBalance[],
  openImmediately = false
): Promise<string> {
  const titleShop = cleanShopLabel(shopName, "GENEL İSTATİSTİK RAPORU");
  const generatedStr = new Date().toLocaleString("tr-TR");

  const allDebt = (summary?.all_time_debt_kurus ?? 0) / 100;
  const allColl = (summary?.all_time_collection_kurus ?? 0) / 100;
  const netRec = (summary?.total_receivables_kurus ?? 0) / 100;
  const rate = allDebt > 0 ? Math.min(100, Number(((allColl / allDebt) * 100).toFixed(1))) : 0;

  const wb = new ExcelJS.Workbook();
  wb.creator = "VeresiyePro";
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  // Sheet 1: Genel Özet
  const wsSum = wb.addWorksheet("GENEL ÖZET", {
    views: [{ showGridLines: true }],
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 1 },
  });
  wsSum.columns = [{ width: 34 }, { width: 26 }];
  styleExecutiveBanner(
    wsSum,
    "B",
    `${titleShop}  —  GENEL İSTATİSTİKLER`,
    `TÜM ZAMANLAR CİRO & TAHSİLAT ÖZETİ   •   DÜZENLEME: ${generatedStr}`,
    COLORS.brand
  );

  const h1 = wsSum.getRow(5);
  h1.values = ["GÖSTERGE", "DEĞER"];
  styleTableHeaderRow(h1);

  const rowsSum: Array<{ label: string; value: number; fmt: string; color: string; bg?: string }> = [
    { label: "Tüm Zamanlar Veresiye (Borç)", value: allDebt, fmt: TL_FORMAT, color: COLORS.roseDark, bg: COLORS.roseBg },
    { label: "Tüm Zamanlar Tahsilat", value: allColl, fmt: TL_FORMAT, color: COLORS.emeraldDark, bg: COLORS.emeraldBg },
    { label: "Güncel Net Alacak", value: netRec, fmt: TL_FORMAT, color: COLORS.blueText, bg: COLORS.blueBg },
    { label: "Tahsilat Oranı", value: rate, fmt: PCT_FORMAT, color: COLORS.amberDark, bg: COLORS.amberBg },
    { label: "Aktif Cari Hesap Sayısı", value: summary?.active_customer_count ?? customers.length, fmt: "#,##0", color: COLORS.slateDark },
    { label: "Borçlu Müşteri Sayısı", value: customers.filter((c) => c.balance_kurus > 0).length, fmt: "#,##0", color: COLORS.slateDark },
  ];

  rowsSum.forEach((item, idx) => {
    const r = wsSum.getRow(6 + idx);
    r.height = 28;
    r.getCell(1).value = item.label;
    r.getCell(1).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.slateDark } };
    r.getCell(1).alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    r.getCell(2).value = Number(item.value.toFixed(2));
    r.getCell(2).numFmt = item.fmt;
    r.getCell(2).font = { name: FONT_NAME, size: 12, bold: true, color: { argb: item.color } };
    r.getCell(2).alignment = { vertical: "middle", horizontal: "right" };
    for (let c = 1; c <= 2; c++) {
      if (item.bg) {
        r.getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: item.bg } };
      }
      applyThinBorders(r.getCell(c));
    }
  });

  // Sheet 2: Müşteri Sıralaması
  const wsList = wb.addWorksheet("MÜŞTERİ SIRALAMASI", {
    views: [{ state: "frozen", ySplit: 5, showGridLines: true }],
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  wsList.columns = [
    { width: 7 },  // A #
    { width: 32 }, // B Müşteri
    { width: 17 }, // C Telefon
    { width: 20 }, // D Toplam Borç
    { width: 20 }, // E Toplam Tahsilat
    { width: 20 }, // F Güncel Bakiye
    { width: 13 }, // G İşlem Sayısı
  ];
  styleExecutiveBanner(
    wsList,
    "G",
    `${titleShop}  —  MÜŞTERİ BAKİYE SIRALAMASI`,
    `TOPLAM ${customers.length} AKTİF CARİ   •   GÜNCEL ALACAK: ${formatKurusToTL(summary?.total_receivables_kurus ?? 0)}   •   ${generatedStr}`,
    COLORS.skyAccent
  );

  const h2 = wsList.getRow(5);
  h2.values = [
    "#",
    "MÜŞTERİ",
    "TELEFON",
    "TOPLAM BORÇ (₺)",
    "TOPLAM TAHSİLAT (₺)",
    "GÜNCEL BAKİYE (₺)",
    "İŞLEM",
  ];
  styleTableHeaderRow(h2);
  wsList.autoFilter = "A5:G5";

  const sorted = [...customers].sort((a, b) => b.balance_kurus - a.balance_kurus);
  sorted.forEach((c, idx) => {
    const r = wsList.getRow(6 + idx);
    r.height = 23;
    r.values = [
      idx + 1,
      c.full_name,
      c.phone || "—",
      Number((c.total_debit_kurus / 100).toFixed(2)),
      Number((c.total_credit_kurus / 100).toFixed(2)),
      Number((c.balance_kurus / 100).toFixed(2)),
      c.entry_count,
    ];
    r.eachCell((cell, col) => {
      cell.font = { name: FONT_NAME, size: 10, color: { argb: COLORS.slateText } };
      if (idx % 2 === 1) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
      }
      applyThinBorders(cell);
      if (col === 1 || col === 3 || col === 7) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      }
    });
    r.getCell(2).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.slateDark } };
    r.getCell(4).numFmt = TL_FORMAT;
    r.getCell(4).alignment = { vertical: "middle", horizontal: "right" };
    r.getCell(4).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.roseDark } };
    r.getCell(5).numFmt = TL_FORMAT;
    r.getCell(5).alignment = { vertical: "middle", horizontal: "right" };
    r.getCell(5).font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLORS.emeraldDark } };
    r.getCell(6).numFmt = TL_FORMAT;
    r.getCell(6).alignment = { vertical: "middle", horizontal: "right" };
    r.getCell(6).font = {
      name: FONT_NAME,
      size: 10,
      bold: true,
      color: { argb: c.balance_kurus > 0 ? COLORS.midnight : COLORS.emeraldDark },
    };
    r.getCell(7).numFmt = "#,##0";
  });

  if (sorted.length > 0) {
    const tNum = 6 + sorted.length;
    const tr = wsList.getRow(tNum);
    tr.height = 30;
    wsList.mergeCells(`A${tNum}:C${tNum}`);
    tr.getCell(1).value = `GENEL TOPLAM (${sorted.length} CARİ)`;
    tr.getCell(1).alignment = { vertical: "middle", horizontal: "right" };
    tr.getCell(1).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.midnight } };
    tr.getCell(4).value = {
      formula: `SUM(D6:D${tNum - 1})`,
      result: Number((sorted.reduce((s, c) => s + c.total_debit_kurus, 0) / 100).toFixed(2)),
    };
    tr.getCell(5).value = {
      formula: `SUM(E6:E${tNum - 1})`,
      result: Number((sorted.reduce((s, c) => s + c.total_credit_kurus, 0) / 100).toFixed(2)),
    };
    tr.getCell(6).value = {
      formula: `SUM(F6:F${tNum - 1})`,
      result: Number((sorted.reduce((s, c) => s + c.balance_kurus, 0) / 100).toFixed(2)),
    };
    tr.getCell(7).value = {
      formula: `SUM(G6:G${tNum - 1})`,
      result: sorted.reduce((s, c) => s + c.entry_count, 0),
    };
    for (let col = 1; col <= 7; col++) {
      const cell = tr.getCell(col);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.totalBg } };
      cell.border = {
        top: { style: "medium", color: { argb: COLORS.midnight } },
        bottom: { style: "medium", color: { argb: COLORS.midnight } },
        left: { style: "thin", color: { argb: COLORS.borderMed } },
        right: { style: "thin", color: { argb: COLORS.borderMed } },
      };
    }
    tr.getCell(4).numFmt = TL_FORMAT;
    tr.getCell(4).alignment = { vertical: "middle", horizontal: "right" };
    tr.getCell(4).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.roseDark } };
    tr.getCell(5).numFmt = TL_FORMAT;
    tr.getCell(5).alignment = { vertical: "middle", horizontal: "right" };
    tr.getCell(5).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.emeraldDark } };
    tr.getCell(6).numFmt = TL_FORMAT;
    tr.getCell(6).alignment = { vertical: "middle", horizontal: "right" };
    tr.getCell(6).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.midnight } };
    tr.getCell(7).numFmt = "#,##0";
    tr.getCell(7).alignment = { vertical: "middle", horizontal: "center" };
    tr.getCell(7).font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLORS.midnight } };
  }

  const buf = await wb.xlsx.writeBuffer();
  const base64 = bufferToBase64(buf);
  return api.saveExcelAndOpen(
    `Istatistikler_${timestampSuffix()}.xlsx`,
    base64,
    {
      openImmediately,
      archiveType: "stats_excel",
      archiveTitle: `İstatistik Raporu (Excel) — ${titleShop}`,
    }
  );
}

/**
 * Tam dükkan JSON yedeğini doğrudan İndirilenler\VeresiyePro_Yedekler klasörüne kaydeder.
 */
export async function downloadFullShopJson(jsonText: string, shopName: string): Promise<string> {
  const filename = `VeresiyePro_TamYedek_${safeSlug(cleanShopLabel(shopName, "Isletme"))}_${timestampSuffix()}.json`;
  return api.saveTextDownload("VeresiyePro_Yedekler", filename, jsonText, {
    archiveType: "export_json",
    archiveTitle: `Tam Veri Dışa Aktarım (JSON)`,
  });
}
