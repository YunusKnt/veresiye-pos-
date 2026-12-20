import React, { useMemo, useState } from "react";
import { X } from "lucide-react";
import { api } from "../lib/api";
import { formatKurusToTL, parseTLInputToKurus } from "../lib/format";
import { useAutoSaveDraft } from "../hooks/useAutoSaveDraft";
import type { CustomerBalance, LedgerEntryRecord, PaymentMethod, UserSummary } from "../types/domain";

export interface CollectionDraftPayload {
  customerId: string;
  amountText: string;
  paymentMethod: PaymentMethod;
  note: string;
}

interface CollectionModalProps {
  shopId: string;
  deviceId: string;
  activeUser: UserSummary;
  customers: CustomerBalance[];
  preselectedCustomerId?: string | null;
  initialDraft?: CollectionDraftPayload | null;
  onClose: () => void;
  onCommitted: (entry: LedgerEntryRecord) => void;
}

export function CollectionModal({
  shopId,
  deviceId,
  activeUser,
  customers,
  preselectedCustomerId,
  initialDraft,
  onClose,
  onCommitted,
}: CollectionModalProps) {
  const draftKey = "quick_collection";

  const [customerId, setCustomerId] = useState(
    initialDraft?.customerId ?? preselectedCustomerId ?? customers[0]?.customer_id ?? ""
  );
  const [amountText, setAmountText] = useState(initialDraft?.amountText ?? "");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    initialDraft?.paymentMethod ?? "nakit"
  );
  const [note, setNote] = useState(initialDraft?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.customer_id === customerId) ?? null,
    [customers, customerId]
  );

  const parsedAmount = parseTLInputToKurus(amountText) ?? 0;
  const remainingAfter = (selectedCustomer?.balance_kurus ?? 0) - parsedAmount;

  useAutoSaveDraft<CollectionDraftPayload>({
    draftKey,
    formType: "tahsilat",
    customerId: customerId || null,
    operatorId: activeUser.id,
    payload: { customerId, amountText, paymentMethod, note },
    enabled: !saving && (amountText.trim().length > 0 || note.trim().length > 0),
    debounceMs: 250,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!customerId) {
      setError("Lütfen bir müşteri seçin.");
      return;
    }
    const kurus = parseTLInputToKurus(amountText);
    if (kurus === null || kurus <= 0) {
      setError("Geçerli bir tahsilat tutarı girin (örnek: 250,00).");
      return;
    }

    setSaving(true);
    try {
      const entry = await api.recordCollection({
        shop_id: shopId,
        customer_id: customerId,
        amount_kurus: kurus,
        payment_method: paymentMethod,
        note: note.trim() || undefined,
        created_by: activeUser.id,
        device_id: deviceId,
      });
      await api.discardDraft(draftKey);
      onCommitted(entry);
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  };

  const handleWriteOffSmallChange = async () => {
    if (!selectedCustomer) return;
    setError(null);
    setSaving(true);
    try {
      const entry = await api.writeOffSmallChange({
        shop_id: shopId,
        customer_id: selectedCustomer.customer_id,
        actor_user_id: activeUser.id,
        device_id: deviceId,
        max_abs_kurus: 500, // max 5,00 TL
      });
      await api.discardDraft(draftKey);
      onCommitted(entry);
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  };

  const canWriteOffSmallChange =
    selectedCustomer !== null &&
    selectedCustomer.balance_kurus !== 0 &&
    Math.abs(selectedCustomer.balance_kurus) <= 500;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
              Hızlı Tahsilat Al (F3/F6)
            </h2>
            <p className="text-xs text-slate-500">
              Kısmi veya tam ödeme; nakit, kart veya havale olarak işlenir.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Müşteri *
            </label>
            <select
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            >
              {customers.map((c) => (
                <option key={c.customer_id} value={c.customer_id}>
                  {c.full_name}
                  {c.nickname ? ` (${c.nickname})` : ""} — Bakiye: {formatKurusToTL(c.balance_kurus)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Tahsilat Tutarı (₺) *
              </label>
              {selectedCustomer && selectedCustomer.balance_kurus > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setAmountText(
                      (selectedCustomer.balance_kurus / 100).toFixed(2).replace(".", ",")
                    )
                  }
                  className="text-xs font-semibold text-emerald-600 hover:underline"
                >
                  Tamamını Doldur ({formatKurusToTL(selectedCustomer.balance_kurus)})
                </button>
              )}
            </div>
            <input
              type="text"
              autoFocus
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              placeholder="Örn: 500,00"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-lg font-bold tabular-nums focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Ödeme Yöntemi
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "nakit", label: "Nakit" },
                  { id: "kart", label: "Kredi Kartı" },
                  { id: "havale", label: "Havale / EFT" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id)}
                  className={`rounded-lg border px-3 py-2 text-sm font-semibold transition ${
                    paymentMethod === m.id
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Not (Opsiyonel)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Örn: Elden nakit alındı"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          {canWriteOffSmallChange && (
            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-800/60">
              <span>
                Kalan kuruş farkı:{" "}
                <strong>{formatKurusToTL(selectedCustomer!.balance_kurus)}</strong>
              </span>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleWriteOffSmallChange()}
                className="rounded-md bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
              >
                Kuruş Farkını Sıfırla
              </button>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="text-xs text-slate-500">
              Kalan bakiye:{" "}
              <strong className="tabular-nums text-slate-900 dark:text-white">
                {formatKurusToTL(remainingAfter)}
              </strong>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                Vazgeç (Esc)
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {saving ? "Kaydediliyor..." : "Tahsilatı Kaydet"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
