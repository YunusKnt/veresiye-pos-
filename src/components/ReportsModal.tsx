import React, { useEffect, useState } from "react";
import { BarChart3, Download, X } from "lucide-react";
import { api } from "../lib/api";
import { formatDateTR, formatKurusToTL } from "../lib/format";
import { downloadFullShopJson } from "../lib/exporter";
import type { PeriodReport, UserSummary } from "../types/domain";

interface ReportsModalProps {
  shopId: string;
  shopName: string;
  activeUser: UserSummary;
  onClose: () => void;
}

export function ReportsModal({ shopId, shopName, activeUser, onClose }: ReportsModalProps) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const monthStartIso = `${todayIso.slice(0, 8)}01`;

  const [startDate, setStartDate] = useState(monthStartIso);
  const [endDate, setEndDate] = useState(todayIso);
  const [inactiveDays, setInactiveDays] = useState(30);
  const [report, setReport] = useState<PeriodReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReport = async () => {
    setError(null);
    try {
      const r = await api.getPeriodReport(shopId, startDate, endDate, inactiveDays);
      setReport(r);
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    void loadReport();
  }, [shopId, startDate, endDate, inactiveDays]);

  const handleFullExport = async () => {
    try {
      const jsonText = await api.exportFullShopJson(shopId, activeUser.id);
      downloadFullShopJson(jsonText, shopName);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-blue-600" />
            <h2 className="text-lg font-bold">Kasa, Tahsilat &amp; Cari Raporları</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Filters */}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-500">Başlangıç</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-500">Bitiş</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-500">
                  Hareketsizlik (Gün)
                </label>
                <input
                  type="number"
                  min={7}
                  value={inactiveDays}
                  onChange={(e) => setInactiveDays(Number(e.target.value) || 30)}
                  className="w-24 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>

            {activeUser.role === "admin" && (
              <button
                type="button"
                onClick={() => void handleFullExport()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" /> Tüm Veriyi Dışa Aktar (.json)
              </button>
            )}
          </div>

          {report && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Dönem Veresiye</div>
                  <div className="mt-1 text-base font-bold tabular-nums text-rose-600">
                    {formatKurusToTL(report.total_debt_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Toplam Tahsilat</div>
                  <div className="mt-1 text-base font-bold tabular-nums text-emerald-600">
                    {formatKurusToTL(report.total_collection_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Nakit</div>
                  <div className="mt-1 text-base font-bold tabular-nums">
                    {formatKurusToTL(report.cash_collection_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Kredi Kartı</div>
                  <div className="mt-1 text-base font-bold tabular-nums">
                    {formatKurusToTL(report.card_collection_kurus)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Havale / EFT</div>
                  <div className="mt-1 text-base font-bold tabular-nums">
                    {formatKurusToTL(report.transfer_collection_kurus)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                    En Çok Borçlu Müşteriler
                  </h3>
                  <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                    {report.top_debtors.slice(0, 10).map((c) => (
                      <li key={c.customer_id} className="flex justify-between py-1.5">
                        <span className="font-medium">
                          {c.full_name}
                          {c.nickname ? ` (${c.nickname})` : ""}
                        </span>
                        <span className="font-bold tabular-nums text-rose-600">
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
                    {report.inactive_debtors.slice(0, 10).map((c) => (
                      <li key={c.customer_id} className="flex justify-between py-1.5">
                        <div>
                          <div className="font-medium">{c.full_name}</div>
                          <div className="text-slate-400">
                            Son ödeme: {formatDateTR(c.last_payment_at)}
                          </div>
                        </div>
                        <span className="font-bold tabular-nums text-amber-700">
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
