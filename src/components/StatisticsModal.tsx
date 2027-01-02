import { useEffect, useMemo, useState } from "react";
import {
  Award,
  Download,
  Eye,
  FileSpreadsheet,
  FolderOpen,
  PieChart as PieIcon,
  TrendingDown,
  TrendingUp,
  Users,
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
} from "recharts";
import { formatKurusToTL } from "../lib/format";
import { api } from "../lib/api";
import { exportStatisticsXlsx } from "../lib/exporter";
import {
  buildStatisticsReportDocument,
  saveReportDocumentAsPdf,
  type ReportDocumentPayload,
} from "../lib/printer";
import type {
  AppNotifyFn,
  CustomerBalance,
  DashboardSummary,
  PeriodReport,
  ShopSettings,
} from "../types/domain";

interface StatisticsModalProps {
  shopId: string;
  shopName: string;
  shopSettings: ShopSettings | null;
  summary: DashboardSummary | null;
  customers: CustomerBalance[];
  onOpenCustomer: (customerId: string) => void;
  onPreviewReport: (
    doc: ReportDocumentPayload,
    onExportExcel?: () => Promise<string | void>
  ) => void;
  onNotify: AppNotifyFn;
  onClose: () => void;
}

type StatTab = "top_debt_alltime" | "top_paid_alltime" | "top_current_balance";

function formatAxisTL(v: number): string {
  const abs = Math.abs(v);
  if (abs === 0) return "0";
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(".", ",")}M`;
  if (abs >= 1_000) return `${Math.round(v / 1_000)}B`;
  return String(Math.round(v));
}

function shortMonth(ym: string): string {
  const [y, m] = ym.split("-");
  const names = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
  const idx = Number.parseInt(m ?? "", 10) - 1;
  return names[idx] ? `${names[idx]} ${y?.slice(2) ?? ""}` : ym;
}

export function StatisticsModal({
  shopId,
  shopName,
  shopSettings,
  summary,
  customers,
  onOpenCustomer,
  onPreviewReport,
  onNotify,
  onClose,
}: StatisticsModalProps) {
  const [tab, setTab] = useState<StatTab>("top_debt_alltime");
  const [listLimit, setListLimit] = useState<20 | 50 | 0>(20);
  const [trendReport, setTrendReport] = useState<PeriodReport | null>(null);
  const [busy, setBusy] = useState(false);

  // Load last 12 months trend for the visual bar chart
  useEffect(() => {
    const now = new Date();
    const start = new Date(now);
    start.setMonth(start.getMonth() - 11);
    start.setDate(1);
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    api
      .getPeriodReport(shopId, fmt(start), fmt(now), 30)
      .then(setTrendReport)
      .catch(() => {});
  }, [shopId]);

  const allTimeDebt = summary?.all_time_debt_kurus ?? 0;
  const allTimeCollection = summary?.all_time_collection_kurus ?? 0;
  const totalReceivables = summary?.total_receivables_kurus ?? 0;
  const collectionRate =
    allTimeDebt > 0 ? Math.min(100, Math.round((allTimeCollection / allTimeDebt) * 1000) / 10) : 0;

  const debtorCount = useMemo(
    () => customers.filter((c) => c.balance_kurus > 0).length,
    [customers]
  );

  const rankedList = useMemo(() => {
    const arr = [...customers];
    if (tab === "top_debt_alltime") {
      arr.sort((a, b) => b.total_debit_kurus - a.total_debit_kurus);
    } else if (tab === "top_paid_alltime") {
      arr.sort((a, b) => b.total_credit_kurus - a.total_credit_kurus);
    } else {
      arr.sort((a, b) => b.balance_kurus - a.balance_kurus);
    }
    return listLimit === 0 ? arr : arr.slice(0, listLimit);
  }, [customers, tab, listLimit]);

  const maxMetric = useMemo(() => {
    if (rankedList.length === 0) return 1;
    const vals = rankedList.map((c) =>
      tab === "top_debt_alltime"
        ? c.total_debit_kurus
        : tab === "top_paid_alltime"
        ? c.total_credit_kurus
        : Math.max(0, c.balance_kurus)
    );
    return Math.max(1, ...vals);
  }, [rankedList, tab]);

  const chartData = useMemo(
    () =>
      (trendReport?.monthly_trend ?? []).map((t) => ({
        label: shortMonth(t.month_key),
        Veresiye: Number((t.debt_kurus / 100).toFixed(2)),
        Tahsilat: Number((t.collection_kurus / 100).toFixed(2)),
      })),
    [trendReport]
  );

  const handlePreview = () => {
    const doc = buildStatisticsReportDocument(shopName, summary, customers, shopSettings, listLimit);
    onPreviewReport(doc, () => exportStatisticsXlsx(shopName, summary, customers, false));
  };

  const handleDownloadPdf = async () => {
    setBusy(true);
    try {
      const doc = buildStatisticsReportDocument(shopName, summary, customers, shopSettings, listLimit);
      const saved = await saveReportDocumentAsPdf(doc, false);
      onNotify("İstatistik PDF raporu İndirilenler'e kaydedildi.", "success", saved);
    } catch (err) {
      onNotify(`PDF oluşturulamadı: ${String(err)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadExcel = async () => {
    setBusy(true);
    try {
      const saved = await exportStatisticsXlsx(shopName, summary, customers, true);
      onNotify("İstatistik Excel raporu kaydedildi ve açılıyor.", "success", saved);
    } catch (err) {
      onNotify(`Excel oluşturulamadı: ${String(err)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <PieIcon className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold tracking-tight">
                {shopName} — Detaylı İstatistikler &amp; Analiz
              </h2>
              <p className="text-xs text-slate-500">
                Tüm {customers.length} aktif cari hesap üzerinden kesin veriler (iptal/düzenleme hariç)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={handlePreview}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5" /> Anında Önizle
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDownloadPdf()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-900"
            >
              <Download className="h-3.5 w-3.5" /> PDF İndir
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDownloadExcel()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" /> Excel İndir
            </button>
            <button
              type="button"
              onClick={() => void api.openPdfFolder()}
              title="PDF Klasörünü Aç (İndirilenler\VeresiyePro_PDFler)"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <FolderOpen className="h-3.5 w-3.5" />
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
          {/* Shop-wide All-Time Summary Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 dark:border-rose-900 dark:bg-rose-950/30">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-rose-800 dark:text-rose-300">
                <span>Tüm Zamanlar Borç</span>
                <TrendingUp className="h-4 w-4 text-rose-600" />
              </div>
              <div className="mt-2 text-xl font-black tabular-nums text-rose-700 dark:text-rose-400">
                {formatKurusToTL(allTimeDebt)}
              </div>
              <div className="mt-1 text-[11px] text-rose-700/80 dark:text-rose-300/80">
                Toplam verilen veresiye
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900 dark:bg-emerald-950/30">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-emerald-800 dark:text-emerald-300">
                <span>Tüm Zamanlar Tahsilat</span>
                <TrendingDown className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="mt-2 text-xl font-black tabular-nums text-emerald-700 dark:text-emerald-400">
                {formatKurusToTL(allTimeCollection)}
              </div>
              <div className="mt-1 text-[11px] text-emerald-700/80 dark:text-emerald-300/80">
                Toplam geri dönen ödeme
              </div>
            </div>

            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-900 dark:bg-blue-950/30">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-blue-800 dark:text-blue-300">
                <span>Güncel Net Alacak</span>
                <Users className="h-4 w-4 text-blue-600" />
              </div>
              <div className="mt-2 text-xl font-black tabular-nums text-blue-800 dark:text-blue-300">
                {formatKurusToTL(totalReceivables)}
              </div>
              <div className="mt-1 text-[11px] text-blue-700/80 dark:text-blue-300/80">
                {debtorCount} borçlu / {customers.length} toplam müşteri
              </div>
            </div>

            <div className="rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-600 to-blue-700 p-4 text-white shadow-sm">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-indigo-100">
                <span>Tahsilat Oranı</span>
                <Award className="h-4 w-4 text-indigo-200" />
              </div>
              <div className="mt-2 text-xl font-black tabular-nums">
                %{collectionRate.toFixed(1)}
              </div>
              <div className="mt-1 text-[11px] text-indigo-100">
                Verilen borcun geri dönüşü
              </div>
            </div>
          </div>

          {/* 12-Month Trend Chart */}
          {chartData.length > 0 && (
            <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
              <div className="mb-3 flex items-center justify-between">
                <div className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  Son 12 Ay Veresiye vs Tahsilat Trendi
                </div>
              </div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisTL} axisLine={false} tickLine={false} width={48} />
                    <Tooltip
                      formatter={(value: unknown) => `${Number(value || 0).toLocaleString("tr-TR", { minimumFractionDigits: 2 })} ₺`}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar dataKey="Veresiye" fill="#e11d48" radius={[6, 6, 0, 0]} maxBarSize={44} />
                    <Bar dataKey="Tahsilat" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* Customer-based Ranking Tabs + List Limit Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setTab("top_debt_alltime")}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                  tab === "top_debt_alltime"
                    ? "bg-rose-600 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                En Çok Borç Verilenler (Tüm Zamanlar)
              </button>
              <button
                type="button"
                onClick={() => setTab("top_paid_alltime")}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                  tab === "top_paid_alltime"
                    ? "bg-emerald-600 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                En Çok Tahsilat Yapanlar (Tüm Zamanlar)
              </button>
              <button
                type="button"
                onClick={() => setTab("top_current_balance")}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                  tab === "top_current_balance"
                    ? "bg-blue-600 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                Güncel Bakiyesi En Yüksekler
              </button>
            </div>

            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-bold dark:border-slate-700 dark:bg-slate-800">
              {(
                [
                  [20, "İlk 20"],
                  [50, "İlk 50"],
                  [0, `Tümü (${customers.length})`],
                ] as const
              ).map(([lim, lbl]) => (
                <button
                  key={lim}
                  type="button"
                  onClick={() => setListLimit(lim)}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    listLimit === lim
                      ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {/* Ranked Table with Visual Share Bar */}
          <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-slate-100 font-bold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <tr>
                  <th className="w-10 px-3 py-2.5">#</th>
                  <th className="px-3 py-2.5">Müşteri</th>
                  <th className="px-3 py-2.5 text-right">Tüm Zamanlar Borç</th>
                  <th className="px-3 py-2.5 text-right">Tüm Zamanlar Tahsilat</th>
                  <th className="px-3 py-2.5 text-right">Güncel Bakiye</th>
                  <th className="px-3 py-2.5 text-right">İşlem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rankedList.map((c, idx) => {
                  const metric =
                    tab === "top_debt_alltime"
                      ? c.total_debit_kurus
                      : tab === "top_paid_alltime"
                      ? c.total_credit_kurus
                      : Math.max(0, c.balance_kurus);
                  const pct = Math.min(100, Math.max(3, Math.round((metric / maxMetric) * 100)));
                  const barColor =
                    tab === "top_debt_alltime"
                      ? "bg-rose-500"
                      : tab === "top_paid_alltime"
                      ? "bg-emerald-500"
                      : "bg-blue-600";

                  return (
                    <tr
                      key={c.customer_id}
                      onClick={() => {
                        onClose();
                        onOpenCustomer(c.customer_id);
                      }}
                      className="cursor-pointer transition hover:bg-blue-50 dark:hover:bg-blue-950/30"
                    >
                      <td className="px-3 py-2.5 font-bold text-slate-400">{idx + 1}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-slate-900 dark:text-white">{c.full_name}</div>
                        <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                        {formatKurusToTL(c.total_debit_kurus)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                        {formatKurusToTL(c.total_credit_kurus)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold tabular-nums text-slate-900 dark:text-white">
                        {formatKurusToTL(c.balance_kurus)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-500">
                        {c.entry_count}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
