import React, { useMemo, useState } from "react";
import { AlertOctagon, Plus, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { formatKurusToTL, parseTLInputToKurus } from "../lib/format";
import { useAutoSaveDraft } from "../hooks/useAutoSaveDraft";
import type { CustomerBalance, LedgerEntryRecord, LedgerItemInput, UserSummary } from "../types/domain";

interface LineDraft {
  productName: string;
  barcode: string;
  quantityText: string;
  unitPriceText: string;
}

export interface DebtDraftPayload {
  customerId: string;
  mode: "quick" | "itemized";
  amountText: string;
  note: string;
  lines: LineDraft[];
}

const QUICK_PRODUCTS: Array<{ name: string; priceText: string }> = [
  { name: "Ekmek", priceText: "12,50" },
  { name: "Süt 1L", priceText: "42,00" },
  { name: "Yumurta (15'li)", priceText: "95,00" },
  { name: "Su 1.5L", priceText: "15,00" },
  { name: "Çay 500g", priceText: "110,00" },
];

interface DebtModalProps {
  shopId: string;
  deviceId: string;
  activeUser: UserSummary;
  customers: CustomerBalance[];
  preselectedCustomerId?: string | null;
  initialDraft?: DebtDraftPayload | null;
  onClose: () => void;
  onCommitted: (entry: LedgerEntryRecord) => void;
}

export function DebtModal({
  shopId,
  deviceId,
  activeUser,
  customers,
  preselectedCustomerId,
  initialDraft,
  onClose,
  onCommitted,
}: DebtModalProps) {
  const draftKey = "quick_debt";

  const [customerId, setCustomerId] = useState(
    initialDraft?.customerId ?? preselectedCustomerId ?? customers[0]?.customer_id ?? ""
  );
  const [mode, setMode] = useState<"quick" | "itemized">(initialDraft?.mode ?? "quick");
  const [amountText, setAmountText] = useState(initialDraft?.amountText ?? "");
  const [note, setNote] = useState(initialDraft?.note ?? "");
  const [lines, setLines] = useState<LineDraft[]>(
    initialDraft?.lines ?? [{ productName: "", barcode: "", quantityText: "1", unitPriceText: "" }]
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.customer_id === customerId) ?? null,
    [customers, customerId]
  );

  const computedItemized = useMemo(() => {
    const parsedItems: LedgerItemInput[] = [];
    let totalKurus = 0;
    for (const line of lines) {
      if (!line.productName.trim() && !line.unitPriceText.trim()) continue;
      const qty = Number.parseFloat(line.quantityText.replace(",", "."));
      const unitKurus = parseTLInputToKurus(line.unitPriceText);
      if (!Number.isFinite(qty) || qty <= 0 || unitKurus === null || unitKurus < 0) {
        return { valid: false, totalKurus: 0, items: [] as LedgerItemInput[] };
      }
      const lineTotal = Math.round(qty * unitKurus);
      totalKurus += lineTotal;
      parsedItems.push({
        product_name: line.productName.trim(),
        barcode: line.barcode.trim() || undefined,
        quantity: qty,
        unit_price_kurus: unitKurus,
        line_total_kurus: lineTotal,
      });
    }
    return { valid: parsedItems.length > 0 && totalKurus > 0, totalKurus, items: parsedItems };
  }, [lines]);

  const effectiveAmountKurus = useMemo(() => {
    if (mode === "itemized") return computedItemized.totalKurus;
    return parseTLInputToKurus(amountText) ?? 0;
  }, [mode, amountText, computedItemized.totalKurus]);

  const projectedBalance = (selectedCustomer?.balance_kurus ?? 0) + effectiveAmountKurus;
  const willExceedLimit =
    Boolean(selectedCustomer) &&
    selectedCustomer!.credit_limit_kurus > 0 &&
    projectedBalance > selectedCustomer!.credit_limit_kurus;

  useAutoSaveDraft<DebtDraftPayload>({
    draftKey,
    formType: "borc",
    customerId: customerId || null,
    operatorId: activeUser.id,
    payload: { customerId, mode, amountText, note, lines },
    enabled: !saving && (amountText.trim().length > 0 || note.trim().length > 0 || lines.some((l) => l.productName.trim().length > 0)),
    debounceMs: 250,
  });

  const addQuickProduct = (name: string, priceText: string) => {
    setMode("itemized");
    setLines((prev) => {
      const cleaned = prev.filter((l) => l.productName.trim() || l.unitPriceText.trim());
      return [...cleaned, { productName: name, barcode: "", quantityText: "1", unitPriceText: priceText }];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!customerId) {
      setError("Lütfen bir müşteri seçin.");
      return;
    }

    let amountKurus = 0;
    let items: LedgerItemInput[] = [];

    if (mode === "quick") {
      const parsed = parseTLInputToKurus(amountText);
      if (parsed === null || parsed <= 0) {
        setError("Geçerli bir borç tutarı girin (örnek: 125,50).");
        return;
      }
      amountKurus = parsed;
    } else {
      if (!computedItemized.valid) {
        setError("Tüm ürün satırlarında ürün adı, adet ve birim fiyat geçerli olmalıdır.");
        return;
      }
      amountKurus = computedItemized.totalKurus;
      items = computedItemized.items;
    }

    setSaving(true);
    try {
      const entry = await api.recordDebt({
        shop_id: shopId,
        customer_id: customerId,
        amount_kurus: amountKurus,
        note: note.trim() || undefined,
        items,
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-bold text-rose-600 dark:text-rose-400">
              Hızlı Borç Ekle (F2/F5)
            </h2>
            <p className="text-xs text-slate-500">
              Kayıt anında deftere eklenir; yazarken elektrik gitse bile taslak korunur.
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
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            >
              {customers.map((c) => (
                <option key={c.customer_id} value={c.customer_id}>
                  {c.full_name}
                  {c.nickname ? ` (${c.nickname})` : ""} — Bakiye: {formatKurusToTL(c.balance_kurus)}
                </option>
              ))}
            </select>
          </div>

          {selectedCustomer?.status === "kara_liste" && (
            <div className="flex items-start gap-2 rounded-lg border border-red-400 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
              <AlertOctagon className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <strong>KARA LİSTE UYARISI:</strong> Bu müşteri kara listede işaretli. Yeni veresiye vermeden önce kontrol edin.
              </div>
            </div>
          )}

          {willExceedLimit && selectedCustomer && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertOctagon className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div>
                <strong>Borç Limiti Aşılıyor:</strong> Limit{" "}
                <span className="font-bold">{formatKurusToTL(selectedCustomer.credit_limit_kurus)}</span>,
                bu işlemle yeni bakiye{" "}
                <span className="font-bold">{formatKurusToTL(projectedBalance)}</span> olacak.
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 p-0.5 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setMode("quick")}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  mode === "quick"
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                Tek Tutar (Hızlı)
              </button>
              <button
                type="button"
                onClick={() => setMode("itemized")}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  mode === "itemized"
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                Kalemli / Barkodlu
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {QUICK_PRODUCTS.map((qp) => (
                <button
                  key={qp.name}
                  type="button"
                  onClick={() => addQuickProduct(qp.name, qp.priceText)}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                >
                  + {qp.name}
                </button>
              ))}
            </div>
          </div>

          {mode === "quick" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Borç Tutarı (₺) *
                </label>
                <input
                  type="text"
                  autoFocus
                  value={amountText}
                  onChange={(e) => setAmountText(e.target.value)}
                  placeholder="Örn: 145,50"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-lg font-bold tabular-nums focus:border-rose-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Açıklama / Ürünler
                </label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Ekmek, süt, sigara..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:border-rose-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                {lines.map((line, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={line.productName}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, productName: e.target.value } : l))
                        )
                      }
                      placeholder="Ürün adı"
                      className="col-span-4 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      value={line.barcode}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, barcode: e.target.value } : l))
                        )
                      }
                      placeholder="Barkod (ops.)"
                      className="col-span-3 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      value={line.quantityText}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, quantityText: e.target.value } : l))
                        )
                      }
                      placeholder="Adet"
                      className="col-span-2 rounded-lg border border-slate-300 px-2 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      value={line.unitPriceText}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, unitPriceText: e.target.value } : l))
                        )
                      }
                      placeholder="Birim ₺"
                      className="col-span-2 rounded-lg border border-slate-300 px-2 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-rose-600 dark:hover:bg-slate-800"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setLines((prev) => [
                      ...prev,
                      { productName: "", barcode: "", quantityText: "1", unitPriceText: "" },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline"
                >
                  <Plus className="h-3.5 w-3.5" /> Satır Ekle
                </button>
                <div className="text-sm font-bold tabular-nums">
                  Toplam: {formatKurusToTL(computedItemized.totalKurus)}
                </div>
              </div>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Genel not (opsiyonel)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          )}

          <div className="flex items-center justify-between border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="text-xs text-slate-500">
              İşlem sonrası tahmini bakiye:{" "}
              <strong className="tabular-nums text-slate-900 dark:text-white">
                {formatKurusToTL(projectedBalance)}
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
                className="rounded-lg bg-rose-600 px-5 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                {saving ? "Kaydediliyor..." : "Borcu Kaydet"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
