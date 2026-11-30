import { useEffect, useRef, useState } from "react";
import { MessageCircle, X } from "lucide-react";
import { api } from "../lib/api";
import {
  buildDailySummaryText,
  normalizeTurkishPhoneForWhatsApp,
  openWhatsAppSummary,
} from "../lib/whatsapp";

interface Props {
  shopId: string;
  shopName: string;
  onClose: () => void;
}

/** Günün alacak özetini, kayıtlı kendi WhatsApp numarana tek tuşla (Enter) gönderir. */
export function WhatsAppSummaryModal({ shopId, shopName, onClose }: Props) {
  const [phone, setPhone] = useState("");
  const [preview, setPreview] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.getOwnerWhatsApp().then(setPhone).catch(() => undefined);
    Promise.all([api.getDashboardSummary(shopId), api.listCustomersWithBalances(shopId, "", "aktif")])
      .then(([summary, list]) => setPreview(buildDailySummaryText(shopName, summary, list)))
      .catch((e) => setError(String(e)));
    inputRef.current?.focus();
  }, [shopId, shopName]);

  const send = async () => {
    if (!normalizeTurkishPhoneForWhatsApp(phone)) {
      setError("Geçerli bir cep telefonu girin (05XX XXX XX XX).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setOwnerWhatsApp(phone);
      await openWhatsAppSummary(phone, preview);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <MessageCircle className="h-5 w-5 text-emerald-600" /> WhatsApp Özet
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
          Özetin gideceği telefon (bir kez kaydedilir)
        </label>
        <input
          ref={inputRef}
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="05XX XXX XX XX"
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
        />

        <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-950">
          {preview || "Özet hazırlanıyor..."}
        </pre>

        {error && <p className="mt-2 text-xs font-semibold text-rose-600">{error}</p>}

        <div className="mt-4 flex items-center justify-between">
          <span className="text-xs text-slate-500">Enter: kaydet ve WhatsApp'ı aç · Esc: kapat</span>
          <button
            type="button"
            disabled={busy || !preview}
            onClick={() => void send()}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            WhatsApp'a Gönder
          </button>
        </div>
      </div>
    </div>
  );
}
