import { useMemo, useState } from "react";
import { Award, Download, FolderOpen, PieChart, TrendingDown, TrendingUp, Users, X } from "lucide-react";
import { formatKurusToTL } from "../lib/format";
import { api } from "../lib/api";
import { printStatisticsReport } from "../lib/printer";
import type { CustomerBalance, DashboardSummary } from "../types/domain";

interface StatisticsModalProps {
  shopName: string;
  summary: DashboardSummary | null;
  customers: CustomerBalance[];
  onOpenCustomer: (customerId: string) => void;
  onClose: () => void;
}

type StatTab = "top_debt_alltime" | "top_paid_alltime" | "top_current_balance";

export function StatisticsModal({
  shopName,
  summary,
  customers,
  onOpenCustomer,
  onClose,
}: StatisticsModalProps) {
  const [tab, setTab] = useState<StatTab>("top_debt_alltime");
  const [pdfMsg, setPdfMsg] = useState<string | null>(null);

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
    return arr.slice(0, 20);
  }, [customers, tab]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <PieChart className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold">{shopName} — Detaylı İstatistikler</h2>
              <p className="text-xs text-slate-500">
                Tüm zamanlar dükkan cirosu ve müşteri bazlı borç/tahsilat sıralamaları
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                setPdfMsg("İstatistik PDF'i hazırlanıyor...");
                const saved = await printStatisticsReport(shopName, summary, customers);
                if (saved) {
                  setPdfMsg(`PDF İndirilenler klasörüne kaydedildi: ${saved}`);
                } else {
                  setPdfMsg(null);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
            >
              <Download className="h-3.5 w-3.5" /> İstatistikleri PDF İndir
            </button>
            <button
              type="button"
              onClick={() => void api.openPdfFolder()}
              title="PDF Klasörünü Aç (İndirilenler\VeresiyePro_PDFler)"
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
            >
              <FolderOpen className="h-3.5 w-3.5" /> PDF Klasörü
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
          {pdfMsg && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
              {pdfMsg}
            </div>
          )}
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

            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 dark:border-indigo-900 dark:bg-indigo-950/30">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-indigo-800 dark:text-indigo-300">
                <span>Tahsilat Oranı</span>
                <Award className="h-4 w-4 text-indigo-600" />
              </div>
              <div className="mt-2 text-xl font-black tabular-nums text-indigo-800 dark:text-indigo-300">
                %{collectionRate.toFixed(1)}
              </div>
              <div className="mt-1 text-[11px] text-indigo-700/80 dark:text-indigo-300/80">
                Verilen borcun geri dönüşü
              </div>
            </div>
          </div>

          {/* Customer-based Ranking Tabs */}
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

          {/* Ranked Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-slate-100 font-bold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <tr>
                  <th className="w-10 px-3 py-2.5">#</th>
                  <th className="px-3 py-2.5">Müşteri</th>
                  <th className="px-3 py-2.5 text-right">Tüm Zamanlar Borç</th>
                  <th className="px-3 py-2.5 text-right">Tüm Zamanlar Tahsilat</th>
                  <th className="px-3 py-2.5 text-right">Güncel Bakiye</th>
                  <th className="px-3 py-2.5 text-right">İşlem Sayısı</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rankedList.map((c, idx) => (
                  <tr
                    key={c.customer_id}
                    onClick={() => {
                      onClose();
                      onOpenCustomer(c.customer_id);
                    }}
                    className="cursor-pointer transition hover:bg-blue-50 dark:hover:bg-blue-950/30"
                  >
                    <td className="px-3 py-2.5 font-bold text-slate-400">{idx + 1}</td>
                    <td className="px-3 py-2.5 font-bold text-slate-900 dark:text-white">
                      {c.full_name}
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
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
