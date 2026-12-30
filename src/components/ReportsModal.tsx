import { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  TrendingUp,
  X,
} from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { api } from "../lib/api";
import { formatDateTR, formatKurusToTL } from "../lib/format";
import { downloadFullShopJson, exportPeriodReportXlsx } from "../lib/exporter";
import {
  buildPeriodReportDocument,
  saveReportDocumentAsPdf,
  type ReportDocumentPayload,
} from "../lib/printer";
import type {
  AppNotifyFn,
  PeriodReport,
  ShopSettings,
  UserSummary,
} from "../types/domain";

interface ReportsModalProps {
  shopId: string;
  shopName: string;
  shopSettings: ShopSettings | null;
  activeUser: UserSummary;
  onOpenCustomer: (customerId: string) => void;
  onPreviewReport: (
    doc: ReportDocumentPayload,
    onExportExcel?: () => Promise<string | void>
  ) => void;
  onNotify: AppNotifyFn;
  onClose: () => void;
}

type RangePreset = "today" | "7d" | "month" | "3m" | "year" | "all" | "custom";

function toLocalIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatAxisTL(v: number): string {
  const abs = Math.abs(v);
  if (abs === 0) return "0";
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(".", ",")}M`;
  if (abs >= 1_000) return `${Math.round(v / 1_000)}B`;
  return String(Math.round(v));
}

function shortMonthLabel(ym: string): string {
  const [y, m] = ym.split("-");
  const names = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
  const idx = Number.parseInt(m ?? "", 10) - 1;
  return names[idx] ? `${names[idx]} ${y?.slice(2) ?? ""}` : ym;
}

const PAY_COLORS = ["#10b981", "#2563eb", "#f59e0b"];

export function ReportsModal({
  shopId,
  shopName,
  shopSettings,
  activeUser,
  onOpenCustomer,
  onPreviewReport,
  onNotify,
  onClose,
}: ReportsModalProps) {
  const todayIso = toLocalIso(new Date());
  const monthStartIso = `${todayIso.slice(0, 8)}01`;

  const [preset, setPreset] = useState<RangePreset>("month");
  const [startDate, setStartDate] = useState(monthStartIso);
  const [endDate, setEndDate] = useState(todayIso);
  const [inactiveDays, setInactiveDays] = useState(30);
  const [report, setReport] = useState<PeriodReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyExport, setBusyExport] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyPreset = (p: RangePreset) => {
    setPreset(p);
    const now = new Date();
    const end = toLocalIso(now);
    if (p === "today") {
      setStartDate(end);
      setEndDate(end);
    } else if (p === "7d") {
      const s = new Date(now);
      s.setDate(s.getDate() - 6);
      setStartDate(toLocalIso(s));
      setEndDate(end);
    } else if (p === "month") {
      setStartDate(`${end.slice(0, 8)}01`);
      setEndDate(end);
    } else if (p === "3m") {
      const s = new Date(now);
      s.setMonth(s.getMonth() - 3);
      setStartDate(toLocalIso(s));
      setEndDate(end);
    } else if (p === "year") {
      setStartDate(`${now.getFullYear()}-01-01`);
      setEndDate(end);
    } else if (p === "all") {
      setStartDate("2000-01-01");
      setEndDate(end);
    }
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getPeriodReport(shopId, startDate, endDate, inactiveDays)
      .then((r) => {
        if (active) setReport(r);
      })
      .catch((err) => {
        if (active) setError(String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shopId, startDate, endDate, inactiveDays]);

  const trendData = useMemo(
    () =>
      (report?.monthly_trend ?? []).map((t) => ({
        label: shortMonthLabel(t.month_key),
        Veresiye: Number((t.debt_kurus / 100).toFixed(2)),
        Tahsilat: Number((t.collection_kurus / 100).toFixed(2)),
      })),
    [report]
  );

  const paymentPieData = useMemo(() => {
    if (!report) return [];
    return [
      { name: "Nakit", value: Number((report.cash_collection_kurus / 100).toFixed(2)) },
      { name: "Kart", value: Number((report.card_collection_kurus / 100).toFixed(2)) },
      { name: "Havale / EFT", value: Number((report.transfer_collection_kurus / 100).toFixed(2)) },
    ].filter((x) => x.value > 0);
  }, [report]);

  const handleOpenPreview = () => {
    if (!report) return;
    const doc = buildPeriodReportDocument(shopName, report, inactiveDays, shopSettings);
    onPreviewReport(doc, () => exportPeriodReportXlsx(shopName, report, false));
  };

  const handleDownloadPdf = async (openImmediately: boolean) => {
    if (!report) return;
    setBusyExport(true);
    try {
      const doc = buildPeriodReportDocument(shopName, report, inactiveDays, shopSettings);
      const savedPath = await saveReportDocumentAsPdf(doc, openImmediately);
      onNotify(
        openImmediately ? "Kasa PDF raporu kaydedildi ve açılıyor." : "Kasa PDF raporu İndirilenler'e kaydedildi.",
        "success",
        savedPath
      );
    } catch (err) {
      onNotify(`PDF oluşturulamadı: ${String(err)}`, "error");
    } finally {
      setBusyExport(false);
    }
  };

  const handleDownloadExcel = async () => {
    if (!report) return;
    setBusyExport(true);
    try {
      const savedPath = await exportPeriodReportXlsx(shopName, report, true);
      onNotify("Kasa Excel raporu kaydedildi ve açılıyor.", "success", savedPath);
    } catch (err) {
      onNotify(`Excel oluşturulamadı: ${String(err)}`, "error");
    } finally {
      setBusyExport(false);
    }
  };

  const handleFullExport = async () => {
    setBusyExport(true);
    try {
      const jsonText = await api.exportFullShopJson(shopId, activeUser.id);
      const savedPath = await downloadFullShopJson(jsonText, shopName);
      onNotify("Tüm dükkan verisi (.json) İndirilenler klasörüne kaydedildi.", "success", savedPath);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyExport(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold tracking-tight">
                Kasa, Tahsilat &amp; Dönem Rapor Merkezi
              </h2>
              <p className="text-xs text-slate-500">
                İptal/düzenleme hariç kesin rakamlar · Tek tıkla canlı önizleme, PDF ve Excel
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!report || busyExport}
              onClick={handleOpenPreview}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5" /> Anında Önizle
            </button>
            <button
              type="button"
              disabled={!report || busyExport}
              onClick={() => void handleDownloadPdf(false)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-900"
            >
              <FileText className="h-3.5 w-3.5" /> PDF İndir
            </button>
            <button
              type="button"
              disabled={!report || busyExport}
              onClick={() => void handleDownloadExcel()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" /> Excel İndir
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Quick Period Presets + Custom Dates */}
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["today", "Bugün"],
                    ["7d", "Son 7 Gün"],
                    ["month", "Bu Ay"],
                    ["3m", "Son 3 Ay"],
                    ["year", "Bu Yıl"],
                    ["all", "Tüm Zamanlar"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => applyPreset(key)}
                    className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                      preset === key
                        ? "bg-blue-600 text-white shadow-xs"
                        : "bg-white text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold text-slate-500">Başlangıç</label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      setPreset("custom");
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold text-slate-500">Bitiş</label>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      setPreset("custom");
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-0.5 block text-[11px] font-semibold text-slate-500">
                    Hareketsizlik (Gün)
                  </label>
                  <input
                    type="number"
                    min={7}
                    value={inactiveDays}
                    onChange={(e) => setInactiveDays(Number(e.target.value) || 30)}
                    className="w-20 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
              </div>
            </div>

            {activeUser.role === "admin" && (
              <button
                type="button"
                disabled={busyExport}
                onClick={() => void handleFullExport()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" /> Tüm Veriyi İndir (.json)
              </button>
            )}
          </div>

          {loading || !report ? (
            <div className="py-12 text-center text-xs text-slate-400">Rapor hesaplanıyor...</div>
          ) : (
            <>
              {/* KPI Row */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3 dark:border-rose-900 dark:bg-rose-950/20">
                  <div className="text-[11px] font-bold text-rose-700 dark:text-rose-300">Dönem Veresiye</div>
                  <div className="mt-1 text-base font-black tabular-nums text-rose-600 dark:text-rose-400">
                    {formatKurusToTL(report.total_debt_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 dark:border-emerald-900 dark:bg-emerald-950/20">
                  <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">Toplam Tahsilat</div>
                  <div className="mt-1 text-base font-black tabular-nums text-emerald-600 dark:text-emerald-400">
                    {formatKurusToTL(report.total_collection_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-[11px] font-semibold text-slate-500">Nakit</div>
                  <div className="mt-1 text-base font-bold tabular-nums">
                    {formatKurusToTL(report.cash_collection_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-[11px] font-semibold text-slate-500">Kredi Kartı</div>
                  <div className="mt-1 text-base font-bold tabular-nums">
                    {formatKurusToTL(report.card_collection_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-[11px] font-semibold text-slate-500">Havale / EFT</div>
                  <div className="mt-1 text-base font-bold tabular-nums">
                    {formatKurusToTL(report.transfer_collection_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 dark:border-blue-900 dark:bg-blue-950/30">
                  <div className="text-[11px] font-bold text-blue-700 dark:text-blue-300">
                    Tahsilat Oranı
                  </div>
                  <div className="mt-1 text-base font-black tabular-nums text-blue-800 dark:text-blue-200">
                    %{report.collection_rate_pct.toFixed(1)}
                  </div>
                  <div className="text-[10px] text-slate-500">{report.entry_count} işlem</div>
                </div>
              </div>

              {/* Charts Row */}
              {(trendData.length > 0 || paymentPieData.length > 0) && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 p-4 lg:col-span-2 dark:border-slate-800">
                    <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                      <TrendingUp className="h-4 w-4 text-blue-600" /> Aylık Veresiye &amp; Tahsilat Grafiği
                    </div>
                    {trendData.length === 0 ? (
                      <div className="flex h-52 items-center justify-center text-xs text-slate-400">
                        Seçilen aralıkta grafik verisi yok.
                      </div>
                    ) : (
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={trendData} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} vertical={false} />
                            <XAxis dataKey="label" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                            <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisTL} axisLine={false} tickLine={false} width={46} />
                            <Tooltip
                              formatter={(value: unknown) => `${Number(value || 0).toLocaleString("tr-TR", { minimumFractionDigits: 2 })} ₺`}
                            />
                            <Legend wrapperStyle={{ fontSize: "11px" }} />
                            <Bar dataKey="Veresiye" fill="#e11d48" radius={[6, 6, 0, 0]} maxBarSize={48} />
                            <Bar dataKey="Tahsilat" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={48} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
                    <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                      Tahsilat Yöntemi Dağılımı
                    </div>
                    {paymentPieData.length === 0 ? (
                      <div className="flex h-52 items-center justify-center text-xs text-slate-400">
                        Bu dönemde tahsilat kaydı yok.
                      </div>
                    ) : (
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={paymentPieData}
                              dataKey="value"
                              nameKey="name"
                              cx="50%"
                              cy="45%"
                              innerRadius={42}
                              outerRadius={70}
                              paddingAngle={3}
                            >
                              {paymentPieData.map((entry, idx) => (
                                <Cell key={entry.name} fill={PAY_COLORS[idx % PAY_COLORS.length]} />
                              ))}
                            </Pie>
                            <Tooltip
                              formatter={(value: unknown) => `${Number(value || 0).toLocaleString("tr-TR", { minimumFractionDigits: 2 })} ₺`}
                            />
                            <Legend wrapperStyle={{ fontSize: "11px" }} />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Top & Inactive Debtors */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                    En Çok Borçlu Müşteriler (Tıklayıp Deftere Gir)
                  </h3>
                  <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                    {report.top_debtors.slice(0, 12).map((c) => (
                      <li
                        key={c.customer_id}
                        onClick={() => {
                          onClose();
                          onOpenCustomer(c.customer_id);
                        }}
                        className="flex cursor-pointer justify-between rounded-md px-2 py-1.5 hover:bg-blue-50 dark:hover:bg-blue-950/30"
                      >
                        <span className="font-semibold">
                          {c.full_name}
                          {c.nickname ? ` (${c.nickname})` : ""}
                        </span>
                        <span className="font-bold tabular-nums text-rose-600 dark:text-rose-400">
                          {formatKurusToTL(c.balance_kurus)}
                        </span>
                      </li>
                    ))}
                    {report.top_debtors.length === 0 && (
                      <li className="py-2 text-slate-400">Borçlu müşteri yok.</li>
                    )}
                  </ul>
                </div>

                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                    Hareketsiz Borçlular ({inactiveDays}+ gündür ödeme yok)
                  </h3>
                  <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                    {report.inactive_debtors.slice(0, 12).map((c) => (
                      <li
                        key={c.customer_id}
                        onClick={() => {
                          onClose();
                          onOpenCustomer(c.customer_id);
                        }}
                        className="flex cursor-pointer justify-between rounded-md px-2 py-1.5 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                      >
                        <div>
                          <div className="font-semibold">{c.full_name}</div>
                          <div className="text-[11px] text-slate-400">
                            Son ödeme: {formatDateTR(c.last_payment_at)}
                          </div>
                        </div>
                        <span className="font-bold tabular-nums text-amber-700 dark:text-amber-400">
                          {formatKurusToTL(c.balance_kurus)}
                        </span>
                      </li>
                    ))}
                    {report.inactive_debtors.length === 0 && (
                      <li className="py-2 text-slate-400">Hareketsiz borçlu bulunmuyor.</li>
                    )}
                  </ul>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
