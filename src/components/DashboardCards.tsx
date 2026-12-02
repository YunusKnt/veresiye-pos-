import React from "react";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Layers, Wallet } from "lucide-react";
import { formatKurusToTL } from "../lib/format";
import type { CustomerFilter, DashboardSummary } from "../types/domain";

interface DashboardCardsProps {
  summary: DashboardSummary | null;
  onSelectFilter: (filter: CustomerFilter) => void;
}

export function DashboardCards({ summary, onSelectFilter }: DashboardCardsProps) {
  const totalReceivables = summary?.total_receivables_kurus ?? 0;
  const allTimeDebt = summary?.all_time_debt_kurus ?? 0;
  const allTimeCollection = summary?.all_time_collection_kurus ?? 0;
  const todayDebt = summary?.today_debt_kurus ?? 0;
  const todayCollection = summary?.today_collection_kurus ?? 0;
  const overdueCount = summary?.overdue_customer_count ?? 0;
  const overLimitCount = summary?.over_limit_customer_count ?? 0;

  return (
    <section className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onSelectFilter("borclular")}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-blue-400 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <span>Toplam Alacak</span>
            <Wallet className="h-4 w-4 text-blue-600" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {formatKurusToTL(totalReceivables)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {summary?.active_customer_count ?? 0} aktif cari hesap
          </div>
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <span>Bugünkü Veresiye</span>
            <ArrowUpRight className="h-4 w-4 text-rose-600" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-rose-600 dark:text-rose-400">
            {formatKurusToTL(todayDebt)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Bugün eklenen borçlar
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <span>Bugünkü Tahsilat</span>
            <ArrowDownLeft className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            {formatKurusToTL(todayCollection)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Nakit, kart ve havale toplamı
          </div>
        </div>

        <button
          type="button"
          onClick={() =>
            onSelectFilter(overdueCount > 0 ? "vadesi_gecen" : "limit_asan")
          }
          className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-left shadow-sm transition hover:border-amber-400 dark:border-amber-900/60 dark:bg-amber-950/30"
        >
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
            <span>Vadesi Geçen / Limit</span>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-2 flex items-baseline gap-3">
            <span className="text-2xl font-bold tabular-nums text-amber-900 dark:text-amber-200">
              {overdueCount}
            </span>
            <span className="text-xs font-medium text-amber-800 dark:text-amber-300">
              vadesi geçen · {overLimitCount} limit aşan
            </span>
          </div>
          <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">
            Listeyi filtrelemek için tıklayın
          </div>
        </button>
      </div>

      {/* All-Time Cumulative Totals Bar */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex items-center justify-between rounded-xl border border-rose-200/80 bg-rose-50/50 px-4 py-2.5 dark:border-rose-900/60 dark:bg-rose-950/20">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-rose-800 dark:text-rose-300">
            <Layers className="h-4 w-4 text-rose-600" />
            <span>Tüm Zamanlar Toplam Borç</span>
          </div>
          <div className="text-lg font-extrabold tabular-nums text-rose-700 dark:text-rose-400">
            {formatKurusToTL(allTimeDebt)}
          </div>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-emerald-200/80 bg-emerald-50/50 px-4 py-2.5 dark:border-emerald-900/60 dark:bg-emerald-950/20">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
            <Layers className="h-4 w-4 text-emerald-600" />
            <span>Tüm Zamanlar Toplam Tahsilat</span>
          </div>
          <div className="text-lg font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
            {formatKurusToTL(allTimeCollection)}
          </div>
        </div>
      </div>
    </section>
  );
}
