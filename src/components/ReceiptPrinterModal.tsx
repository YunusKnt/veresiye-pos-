import { useEffect, useRef, useState } from "react";
import { Printer, X } from "lucide-react";
import { api, type PrinterInfo } from "../lib/api";
import { getReceiptPrinter } from "../lib/receipt";

interface ReceiptPrinterModalProps {
  /** Seçimden hemen sonra fiş basılacaksa true (yazı buna göre değişir). */
  willPrint: boolean;
  onSelect: (printer: string) => void;
  onClose: () => void;
}

/** Fiş yazıcısını bir kez seçtirir: ↑↓ gez, Enter seç, Esc vazgeç. */
export function ReceiptPrinterModal({ willPrint, onSelect, onClose }: ReceiptPrinterModalProps) {
  const [printers, setPrinters] = useState<PrinterInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const saved = getReceiptPrinter();

  useEffect(() => {
    api
      .listPrinters()
      .then(setPrinters)
      .catch((err) => setError(String(err)));
  }, []);

  useEffect(() => {
    if (!printers || printers.length === 0) return;
    const savedIdx = printers.findIndex((p) => p.name === saved);
    const defaultIdx = printers.findIndex((p) => p.is_default);
    buttonRefs.current[savedIdx >= 0 ? savedIdx : Math.max(defaultIdx, 0)]?.focus();
  }, [printers, saved]);

  const moveFocus = (from: number, step: number) => {
    const next = Math.min(Math.max(from + step, 0), (printers?.length ?? 1) - 1);
    buttonRefs.current[next]?.focus();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-1 flex items-center justify-between">
          <h3 className="text-base font-bold">Fiş Yazıcısını Seç</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mb-3 text-xs text-slate-500">
          Bir kez seçmeniz yeterli; sonra F8 doğrudan yazdırır. [↑↓] Gez · [Enter]{" "}
          {willPrint ? "Seç ve yazdır" : "Seç"} · [Esc] Vazgeç
        </p>

        {error && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}
        {!error && printers === null && (
          <div className="py-4 text-center text-sm text-slate-500">Yazıcılar aranıyor...</div>
        )}
        {printers?.length === 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Bu bilgisayarda kurulu yazıcı yok. Önce yazıcıyı Windows&apos;a ekleyin (Ayarlar → Yazıcılar).
          </div>
        )}

        <div className="max-h-80 space-y-1.5 overflow-y-auto p-0.5">
          {printers?.map((p, idx) => (
            <button
              key={p.name}
              ref={(el) => {
                buttonRefs.current[idx] = el;
              }}
              type="button"
              onClick={() => onSelect(p.name)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  moveFocus(idx, e.key === "ArrowDown" ? 1 : -1);
                }
              }}
              className="flex w-full items-center gap-2 rounded-xl border border-slate-300 px-3 py-2.5 text-left text-sm font-semibold hover:bg-slate-100 focus:border-blue-500 focus:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:hover:bg-slate-800 dark:focus:bg-blue-950/60"
            >
              <Printer className="h-4 w-4 shrink-0 text-blue-600" />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {(p.name === saved || p.is_default) && (
                <span className="shrink-0 text-[11px] font-medium text-slate-500">
                  {p.name === saved ? "Seçili" : "Varsayılan"}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
