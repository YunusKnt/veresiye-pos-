import { useEffect, useRef, useState } from "react";
import { FileSpreadsheet, MessageCircle, Printer, RotateCcw, X } from "lucide-react";
import { api } from "../lib/api";
import { formatDateTR, formatKurusToTL, parseTLInputToKurus } from "../lib/format";
import { exportCustomerStatementXlsx } from "../lib/exporter";
import { openWhatsAppReminder } from "../lib/whatsapp";
import { printCustomerStatement } from "../lib/printer";
import type { CustomerBalance, LedgerEntryRecord, UserSummary } from "../types/domain";

interface CustomerLedgerDrawerProps {
  shopId: string;
  shopName: string;
  deviceId: string;
  activeUser: UserSummary;
  customer: CustomerBalance;
  onClose: () => void;
  onEditCustomer: (customer: CustomerBalance) => void;
  onQuickDebt: (customerId: string) => void;
  onQuickCollection: (customerId: string) => void;
  onLedgerChanged: () => void;
}

const ENTRY_LABELS: Record<string, { label: string; color: string }> = {
  borc: { label: "Borç", color: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300" },
  tahsilat: {
    label: "Tahsilat",
    color: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  },
  devir: { label: "Devir", color: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300" },
  yuvarlama: {
    label: "Yuvarlama",
    color: "bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  },
  iptal: {
    label: "İptal (Ters Kayıt)",
    color: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
  },
};

export function CustomerLedgerDrawer({
  shopId,
  shopName,
  deviceId,
  activeUser,
  customer,
  onClose,
  onEditCustomer,
  onQuickDebt,
  onQuickCollection,
  onLedgerChanged,
}: CustomerLedgerDrawerProps) {
  const [entries, setEntries] = useState<LedgerEntryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [voidTargetId, setVoidTargetId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submittingVoid, setSubmittingVoid] = useState(false);

  // Keyboard-only quick debt: type amount, Enter saves, Backspace on empty box goes back to the list.
  const amountRef = useRef<HTMLInputElement | null>(null);
  const noteRef = useRef<HTMLInputElement | null>(null);
  const [quickAmount, setQuickAmount] = useState("");
  const [quickNote, setQuickNote] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickOk, setQuickOk] = useState<string | null>(null);
  const [selectedEntryIdx, setSelectedEntryIdx] = useState(0);

  const quickKurus = parseTLInputToKurus(quickAmount);
  const quickExceedsLimit =
    quickKurus !== null &&
    quickKurus > 0 &&
    customer.credit_limit_kurus > 0 &&
    customer.balance_kurus + quickKurus > customer.credit_limit_kurus;

  const loadEntries = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listCustomerLedger(customer.customer_id);
      setEntries(list);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEntries();
  }, [customer.customer_id]);

  const handleConfirmVoid = async () => {
    if (!voidTargetId) return;
    if (!voidReason.trim()) {
      setError("İptal nedeni zorunludur.");
      return;
    }
    setSubmittingVoid(true);
    setError(null);
    try {
      await api.voidLedgerEntry({
        shop_id: shopId,
        target_entry_id: voidTargetId,
        reason: voidReason.trim(),
        actor_user_id: activeUser.id,
        device_id: deviceId,
      });
      setVoidTargetId(null);
      setVoidReason("");
      await loadEntries();
      onLedgerChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmittingVoid(false);
    }
  };

  const handleQuickDebt = async () => {
    if (quickBusy) return;
    const kurus = parseTLInputToKurus(quickAmount);
    if (kurus === null || kurus <= 0) {
      setError("Geçerli bir borç tutarı girin (örnek: 125,50).");
      return;
    }
    setQuickBusy(true);
    setError(null);
    setQuickOk(null);
    try {
      await api.recordDebt({
        shop_id: shopId,
        customer_id: customer.customer_id,
        amount_kurus: kurus,
        note: quickNote.trim() || undefined,
        items: [],
        created_by: activeUser.id,
        device_id: deviceId,
      });
      setQuickAmount("");
      setQuickNote("");
      setQuickOk(`${formatKurusToTL(kurus)} borç kaydedildi.`);
      await loadEntries();
      onLedgerChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setQuickBusy(false);
      window.setTimeout(() => amountRef.current?.focus(), 0);
    }
  };

  const handleWhatsApp = async () => {
    const ok = await openWhatsAppReminder(shopName, customer);
    if (!ok) {
      setError("WhatsApp hatırlatması için geçerli bir cep telefonu (05XX...) kayıtlı olmalıdır.");
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/50">
      <aside
        onKeyDown={(e) => {
          const t = e.target as HTMLElement;
          const isText = t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
          if (e.key === "Backspace" && !isText) {
            e.preventDefault();
            onClose();
          }
        }}
        className="flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-start justify-between border-b border-slate-200 p-5 dark:border-slate-800">
          <div>
            <h2 className="text-xl font-bold">{customer.full_name}</h2>
            <p className="text-sm text-slate-500">
              {customer.nickname ? `${customer.nickname} · ` : ""}
              {customer.phone || "Telefon yok"}
            </p>
            {customer.address && (
              <p className="mt-0.5 text-xs text-slate-500">{customer.address}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 border-b border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
          <div>
            <div className="text-xs text-slate-500">Güncel Bakiye</div>
            <div className="text-lg font-bold tabular-nums text-rose-600 dark:text-rose-400">
              {formatKurusToTL(customer.balance_kurus)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Borç Limiti</div>
            <div className="text-sm font-semibold tabular-nums">
              {customer.credit_limit_kurus > 0
                ? formatKurusToTL(customer.credit_limit_kurus)
                : "Limitsiz"}
            </div>
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => onQuickDebt(customer.customer_id)}
              className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
            >
              + Borç
            </button>
            <button
              type="button"
              onClick={() => onQuickCollection(customer.customer_id)}
              className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              - Tahsilat
            </button>
            <button
              type="button"
              onClick={() => onEditCustomer(customer)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              Düzenle
            </button>
          </div>
        </div>

        <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <div className="flex gap-2">
            <input
              ref={amountRef}
              data-autofocus="drawer-amount"
              type="text"
              inputMode="decimal"
              autoFocus
              readOnly={quickBusy}
              value={quickAmount}
              onChange={(e) => {
                setQuickAmount(e.target.value);
                setQuickOk(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleQuickDebt();
                } else if (e.key === "Backspace" && !quickAmount && !quickNote) {
                  e.preventDefault();
                  onClose();
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSelectedEntryIdx((i) => Math.min(i + 1, Math.max(entries.length - 1, 0)));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSelectedEntryIdx((i) => Math.max(i - 1, 0));
                } else if (e.key === "Delete" && !quickAmount && !quickNote) {
                  const target = entries[selectedEntryIdx];
                  if (
                    target &&
                    target.entry_type !== "iptal" &&
                    !target.is_voided &&
                    activeUser.role === "admin"
                  ) {
                    e.preventDefault();
                    setVoidTargetId(target.id);
                  }
                }
              }}
              placeholder="Borç tutarı yaz, Enter ile kaydet"
              className="w-44 rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm font-semibold tabular-nums focus:border-rose-500 focus:outline-none dark:border-rose-800 dark:bg-slate-950"
            />
            <input
              ref={noteRef}
              type="text"
              readOnly={quickBusy}
              value={quickNote}
              onChange={(e) => setQuickNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleQuickDebt();
                } else if (e.key === "Backspace" && !quickNote) {
                  e.preventDefault();
                  amountRef.current?.focus();
                }
              }}
              placeholder="Not (Tab ile gel, isteğe bağlı)"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Enter: borcu kaydet · + / F2: borç penceresi · - / F3: tahsilat · ↑↓: kayıt seç, Delete: iptal et · Boşken Backspace veya Esc: listeye dön
          </p>
          {quickExceedsLimit && (
            <p className="mt-1 text-xs font-semibold text-amber-700 dark:text-amber-400">
              Dikkat: bu borçla limit aşılıyor (limit {formatKurusToTL(customer.credit_limit_kurus)}).
            </p>
          )}
          {quickOk && (
            <p className="mt-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              {quickOk}
            </p>
          )}
        </div>

        {/* Phase 4: WhatsApp, Excel Ekstre & Thermal/A4 Print Bar */}
        <div className="flex flex-wrap gap-1.5 border-b border-slate-200 px-5 py-2.5 dark:border-slate-800">
          <button
            type="button"
            onClick={() => void handleWhatsApp()}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Hatırlat
          </button>
          <button
            type="button"
            onClick={() => exportCustomerStatementXlsx(shopName, customer, entries)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" /> Excel (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => printCustomerStatement(shopName, customer, entries, "a4")}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Printer className="h-3.5 w-3.5" /> A4 / PDF
          </button>
          <button
            type="button"
            onClick={() => printCustomerStatement(shopName, customer, entries, "thermal_80")}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            80mm Fiş
          </button>
          <button
            type="button"
            onClick={() => printCustomerStatement(shopName, customer, entries, "thermal_58")}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            58mm Fiş
          </button>
        </div>

        {error && (
          <div className="mx-5 mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        {voidTargetId && (
          <div className="mx-5 mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/40">
            <div className="mb-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
              Ters Kayıt (İptal) Nedeni — Kayıt silinmez, denetim iziyle terslenir
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                autoFocus
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleConfirmVoid();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setVoidTargetId(null);
                    setVoidReason("");
                  } else if (e.key === "Backspace") {
                    e.stopPropagation();
                  }
                }}
                placeholder="Örn: Yanlış müşteriye yazıldı"
                className="flex-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs dark:border-amber-700 dark:bg-slate-950"
              />
              <button
                type="button"
                disabled={submittingVoid}
                onClick={() => void handleConfirmVoid()}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
              >
                Onayla
              </button>
              <button
                type="button"
                onClick={() => {
                  setVoidTargetId(null);
                  setVoidReason("");
                }}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700"
              >
                Vazgeç
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <p className="text-sm text-slate-500">Hareketler yükleniyor...</p>
          ) : entries.length === 0 ? (
            <p className="text-sm text-slate-500">Henüz borç veya tahsilat kaydı yok.</p>
          ) : (
            <ul className="space-y-2.5">
              {entries.map((entry, entryIdx) => {
                const badge = ENTRY_LABELS[entry.entry_type] ?? {
                  label: entry.entry_type,
                  color: "bg-slate-100 text-slate-700",
                };
                const canVoid =
                  entry.entry_type !== "iptal" &&
                  !entry.is_voided &&
                  activeUser.role === "admin";

                return (
                  <li
                    key={entry.id}
                    className={`rounded-xl border p-3.5 ${
                      entryIdx === selectedEntryIdx ? "ring-2 ring-blue-400 " : ""
                    }${
                      entry.is_voided
                        ? "border-slate-200 bg-slate-50 opacity-60 dark:border-slate-800 dark:bg-slate-950/40"
                        : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/70"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-md px-2 py-0.5 text-xs font-semibold ${badge.color}`}
                          >
                            {badge.label}
                          </span>
                          {entry.payment_method && (
                            <span className="text-xs uppercase text-slate-500">
                              · {entry.payment_method}
                            </span>
                          )}
                          {entry.is_voided && (
                            <span className="text-xs font-semibold text-amber-700">
                              (İPTAL EDİLDİ)
                            </span>
                          )}
                        </div>
                        {entry.note && (
                          <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                            {entry.note}
                          </p>
                        )}
                        {entry.items.length > 0 && (
                          <ul className="mt-1.5 space-y-0.5 border-l-2 border-slate-200 pl-2.5 text-xs text-slate-500 dark:border-slate-700">
                            {entry.items.map((it) => (
                              <li key={it.id}>
                                {it.quantity}× {it.product_name} —{" "}
                                {formatKurusToTL(it.line_total_kurus)}
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="mt-1.5 text-xs text-slate-400">
                          {formatDateTR(entry.created_at)} · {entry.created_by_name}
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-1.5">
                        <span
                          className={`text-base font-bold tabular-nums ${
                            entry.signed_amount_kurus > 0
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-emerald-600 dark:text-emerald-400"
                          }`}
                        >
                          {entry.signed_amount_kurus > 0 ? "+" : ""}
                          {formatKurusToTL(entry.signed_amount_kurus)}
                        </span>

                        {canVoid && (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTargetId(entry.id);
                              setVoidReason("");
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 hover:border-amber-400 hover:text-amber-700 dark:border-slate-700 dark:text-slate-300"
                          >
                            <RotateCcw className="h-3 w-3" /> İptal Et
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
