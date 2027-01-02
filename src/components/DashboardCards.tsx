import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Eye,
  EyeOff,
  MessageCircle,
  Wallet,
} from "lucide-react";
import { formatKurusToTL } from "../lib/format";
import type { CustomerFilter, DashboardSummary } from "../types/domain";

interface DashboardCardsProps {
  summary: DashboardSummary | null;
  onSelectFilter: (filter: CustomerFilter) => void;
  onOpenOverdueReminders?: () => void;
}

type MaskKey = "receivables" | "todayDebt" | "todayCollection";
type MaskState = Record<MaskKey, boolean>;

const MASK_STORAGE_KEY = "veresiye_masked_cards_v1";

function loadInitialMask(): MaskState {
  try {
    const raw = window.localStorage.getItem(MASK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MaskState>;
      return {
        receivables: Boolean(parsed.receivables),
        todayDebt: Boolean(parsed.todayDebt),
        todayCollection: Boolean(parsed.todayCollection),
      };
    }
  } catch {
    /* ignore storage errors */
  }
  return { receivables: false, todayDebt: false, todayCollection: false };
}

export function DashboardCards({
  summary,
  onSelectFilter,
  onOpenOverdueReminders,
}: DashboardCardsProps) {
  const [masked, setMasked] = useState<MaskState>(loadInitialMask);

  useEffect(() => {
    try {
      window.localStorage.setItem(MASK_STORAGE_KEY, JSON.stringify(masked));
    } catch {
      /* ignore */
    }
  }, [masked]);

  const toggleOne = (key: MaskKey) => {
    setMasked((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const totalReceivables = summary?.total_receivables_kurus ?? 0;
  const todayDebt = summary?.today_debt_kurus ?? 0;
  const todayCollection = summary?.today_collection_kurus ?? 0;
  const overdueCount = summary?.overdue_customer_count ?? 0;
  const overLimitCount = summary?.over_limit_customer_count ?? 0;

  return (
    <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div
        role="button"
        tabIndex={0}
        onClick={() => toggleOne("receivables")}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleOne("receivables");
          }
        }}
        title={masked.receivables ? "Tutarı görmek için tıklayın" : "Tutarı gizlemek için tıklayın"}
        className="cursor-pointer select-none rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-blue-400 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          <span>Toplam Alacak</span>
          <span className="inline-flex items-center gap-1.5">
            {masked.receivables ? (
              <EyeOff className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <Eye className="h-3.5 w-3.5 text-slate-400" />
            )}
            <Wallet className="h-4 w-4 text-blue-600" />
          </span>
        </div>
        <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
          {masked.receivables ? "•••••• ₺" : formatKurusToTL(totalReceivables)}
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>{summary?.active_customer_count ?? 0} aktif cari</span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectFilter("borclular");
            }}
            className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
          >
            Borçlular →
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => toggleOne("todayDebt")}
        title={masked.todayDebt ? "Tutarı görmek için tıklayın" : "Tutarı gizlemek için tıklayın"}
        className="select-none rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-rose-300 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          <span>Bugünkü Veresiye</span>
          <span className="inline-flex items-center gap-1.5">
            {masked.todayDebt ? (
              <EyeOff className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <Eye className="h-3.5 w-3.5 text-slate-400" />
            )}
            <ArrowUpRight className="h-4 w-4 text-rose-600" />
          </span>
        </div>
        <div className="mt-2 text-2xl font-bold tabular-nums text-rose-600 dark:text-rose-400">
          {masked.todayDebt ? "•••••• ₺" : formatKurusToTL(todayDebt)}
        </div>
        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {masked.todayDebt ? "Görmek için karta tıklayın" : "Bugün eklenen borçlar"}
        </div>
      </button>

      <button
        type="button"
        onClick={() => toggleOne("todayCollection")}
        title={masked.todayCollection ? "Tutarı görmek için tıklayın" : "Tutarı gizlemek için tıklayın"}
        className="select-none rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-emerald-300 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          <span>Bugünkü Tahsilat</span>
          <span className="inline-flex items-center gap-1.5">
            {masked.todayCollection ? (
              <EyeOff className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <Eye className="h-3.5 w-3.5 text-slate-400" />
            )}
            <ArrowDownLeft className="h-4 w-4 text-emerald-600" />
          </span>
        </div>
        <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
          {masked.todayCollection ? "•••••• ₺" : formatKurusToTL(todayCollection)}
        </div>
        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {masked.todayCollection ? "Görmek için karta tıklayın" : "Nakit, kart ve havale toplamı"}
        </div>
      </button>

      <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-left shadow-sm transition hover:border-amber-400 dark:border-amber-900/60 dark:bg-amber-950/30">
        <button
          type="button"
          onClick={() =>
            onSelectFilter(overdueCount > 0 ? "vadesi_gecen" : "limit_asan")
          }
          className="w-full text-left"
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
        </button>
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={() =>
              onSelectFilter(overdueCount > 0 ? "vadesi_gecen" : "limit_asan")
            }
            className="text-amber-700 hover:underline dark:text-amber-400"
          >
            Listeyi filtrele
          </button>
          {onOpenOverdueReminders && overdueCount > 0 && (
            <button
              type="button"
              onClick={onOpenOverdueReminders}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-emerald-700"
            >
              <MessageCircle className="h-3 w-3" /> Hatırlat
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
