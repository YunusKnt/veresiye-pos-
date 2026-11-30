import { useEffect, useMemo, useRef, useState } from "react";
import { FileSpreadsheet, Printer, X } from "lucide-react";
import { api } from "../lib/api";
import { formatDateTR, formatKurusToTL } from "../lib/format";
import { exportDebtorListXlsx } from "../lib/exporter";
import { printDebtorList } from "../lib/printer";
import type { CustomerBalance } from "../types/domain";

interface Props {
  shopId: string;
  shopName: string;
  onClose: () => void;
  onOpenCustomer: (customerId: string) => void;
}

const fold = (s: string) =>
  s.toLocaleLowerCase("tr-TR").replace(/ı/g, "i").normalize("NFD").replace(/[̀-ͯ]/g, "");

export function DebtorListModal({ shopId, shopName, onClose, onOpenCustomer }: Props) {
  const [all, setAll] = useState<CustomerBalance[]>([]);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .listCustomersWithBalances(shopId, "", "aktif")
      .then((l) => setAll(l.filter((c) => c.balance_kurus > 0)))
      .catch((e) => setError(String(e)));
    inputRef.current?.focus();
  }, [shopId]);

  const rows = useMemo(() => {
    const f = fold(q.trim());
    return all
      .filter((c) => !f || fold(`${c.full_name} ${c.nickname} ${c.phone}`).includes(f))
      .sort((a, b) => b.balance_kurus - a.balance_kurus);
  }, [all, q]);

  const total = rows.reduce((a, c) => a + c.balance_kurus, 0);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const c = rows[selected];
      if (c) onOpenCustomer(c.customer_id);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
      e.preventDefault();
      printDebtorList(shopName, rows);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        onKeyDown={onKeyDown}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-900"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-bold">Borçlu Listesi ({rows.length} kişi)</h2>
          <button type="button" onClick={onClose} aria-label="Kapat">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSelected(0);
            }}
            placeholder="Ara..."
            className="min-w-[10rem] flex-1 rounded-lg border px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
          />
          <button
            type="button"
            onClick={() => printDebtorList(shopName, rows)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white"
          >
            <Printer className="h-3.5 w-3.5" /> Yazdır (Ctrl+P)
          </button>
          <button
            type="button"
            onClick={() => exportDebtorListXlsx(shopName, rows)}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-green-600" /> Excel
          </button>
        </div>

        <div className="overflow-auto rounded-lg border dark:border-slate-700">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs dark:bg-slate-800">
              <tr>
                <th className="px-3 py-2">Müşteri</th>
                <th className="px-3 py-2">Telefon</th>
                <th className="px-3 py-2">Son işlem</th>
                <th className="px-3 py-2 text-right">Bakiye</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-center text-slate-500">
                    Borçlu yok
                  </td>
                </tr>
              )}
              {rows.map((c, i) => (
                <tr
                  key={c.customer_id}
                  onClick={() => setSelected(i)}
                  onDoubleClick={() => onOpenCustomer(c.customer_id)}
                  className={`cursor-pointer border-t dark:border-slate-700 ${
                    i === selected ? "bg-blue-50 dark:bg-slate-800" : ""
                  }`}
                >
                  <td className="px-3 py-1.5 font-medium">
                    {c.full_name}
                    {c.nickname ? <span className="text-slate-500"> ({c.nickname})</span> : null}
                  </td>
                  <td className="px-3 py-1.5">{c.phone}</td>
                  <td className="px-3 py-1.5">{c.last_tx_at ? formatDateTR(c.last_tx_at) : "-"}</td>
                  <td className="px-3 py-1.5 text-right font-semibold tabular-nums">
                    {formatKurusToTL(c.balance_kurus)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex items-center justify-between text-sm">
          <span className="text-xs text-slate-500">
            ↑↓: seç · Enter: defteri aç · Ctrl+P: yazdır · Esc: kapat
          </span>
          <strong>Toplam: {formatKurusToTL(total)}</strong>
        </div>
        {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      </div>
    </div>
  );
}
