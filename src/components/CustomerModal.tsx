import React, { useState } from "react";
import { BookUser, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { formatKurusToTL, parseTLInputToKurus } from "../lib/format";
import { useAutoSaveDraft } from "../hooks/useAutoSaveDraft";
import { ContactsPickerModal } from "./ContactsPickerModal";
import type { CustomerBalance, CustomerStatus, UserSummary } from "../types/domain";

export interface CustomerDraftPayload {
  fullName: string;
  nickname: string;
  phone: string;
  address: string;
  note: string;
  creditLimitText: string;
  dueDaysText: string;
  status: CustomerStatus;
}

interface CustomerModalProps {
  shopId: string;
  activeUser: UserSummary;
  editingCustomer: CustomerBalance | null;
  initialDraft?: CustomerDraftPayload | null;
  onClose: () => void;
  onSaved: (customer: CustomerBalance) => void;
  onDeleted?: (deletedName: string) => void;
}

export function CustomerModal({
  shopId,
  activeUser,
  editingCustomer,
  initialDraft,
  onClose,
  onSaved,
  onDeleted,
}: CustomerModalProps) {
  const isEdit = Boolean(editingCustomer);
  const draftKey = isEdit ? `customer_edit_${editingCustomer!.customer_id}` : "customer_form";

  const [fullName, setFullName] = useState(
    initialDraft?.fullName ?? editingCustomer?.full_name ?? ""
  );
  const [nickname, setNickname] = useState(
    initialDraft?.nickname ?? editingCustomer?.nickname ?? ""
  );
  const [phone, setPhone] = useState(
    initialDraft?.phone ?? editingCustomer?.phone ?? ""
  );
  const [address, setAddress] = useState(
    initialDraft?.address ?? editingCustomer?.address ?? ""
  );
  const [note, setNote] = useState(
    initialDraft?.note ?? editingCustomer?.note ?? ""
  );
  const [creditLimitText, setCreditLimitText] = useState(
    initialDraft?.creditLimitText ??
      (editingCustomer ? (editingCustomer.credit_limit_kurus / 100).toFixed(2).replace(".", ",") : "1000,00")
  );
  const [dueDaysText, setDueDaysText] = useState(
    initialDraft?.dueDaysText ?? String(editingCustomer?.due_days ?? 30)
  );
  const [status, setStatus] = useState<CustomerStatus>(
    initialDraft?.status ?? editingCustomer?.status ?? "aktif"
  );
  const [showContactsPicker, setShowContactsPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useAutoSaveDraft<CustomerDraftPayload>({
    draftKey,
    formType: "musteri",
    customerId: editingCustomer?.customer_id ?? null,
    operatorId: activeUser.id,
    payload: {
      fullName,
      nickname,
      phone,
      address,
      note,
      creditLimitText,
      dueDaysText,
      status,
    },
    enabled: !saving && (fullName.trim().length > 0 || phone.trim().length > 0),
    debounceMs: 250,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!fullName.trim()) {
      setError("Ad Soyad alanı zorunludur.");
      return;
    }
    const limitKurus = creditLimitText.trim()
      ? parseTLInputToKurus(creditLimitText)
      : 0;
    if (limitKurus === null || limitKurus < 0) {
      setError("Borç limiti geçersiz (örnek: 1.500,00).");
      return;
    }
    const dueDays = Number.parseInt(dueDaysText, 10);
    if (Number.isNaN(dueDays) || dueDays < 0) {
      setError("Vade günü 0 veya pozitif tam sayı olmalıdır.");
      return;
    }

    setSaving(true);
    try {
      const saved = isEdit
        ? await api.updateCustomer({
            id: editingCustomer!.customer_id,
            shop_id: shopId,
            full_name: fullName.trim(),
            nickname: nickname.trim() || undefined,
            phone: phone.trim() || undefined,
            address: address.trim() || undefined,
            note: note.trim() || undefined,
            credit_limit_kurus: limitKurus,
            due_days: dueDays,
            status,
            actor_user_id: activeUser.id,
          })
        : await api.createCustomer({
            shop_id: shopId,
            full_name: fullName.trim(),
            nickname: nickname.trim() || undefined,
            phone: phone.trim() || undefined,
            address: address.trim() || undefined,
            note: note.trim() || undefined,
            credit_limit_kurus: limitKurus,
            due_days: dueDays,
            created_by: activeUser.id,
          });

      await api.discardDraft(draftKey);
      onSaved(saved);
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  };

  const isCashier = activeUser.role === "kasiyer";

  const handleDeleteCustomer = async () => {
    if (!editingCustomer) return;
    if (editingCustomer.balance_kurus !== 0) {
      setError(
        `Bu müşterinin ${formatKurusToTL(editingCustomer.balance_kurus)} bakiyesi var. Silmek için önce bakiyeyi 0,00 ₺ yapın.`
      );
      return;
    }
    if (
      !window.confirm(
        `"${editingCustomer.full_name}" profilini ve tüm geçmiş kayıtlarını kalıcı olarak silmek istediğinize emin misiniz?\n\n(Silmeden önce otomatik güvenlik yedeği alınacaktır.)`
      )
    ) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const deletedName = await api.deleteCustomer(
        shopId,
        editingCustomer.customer_id,
        activeUser.id
      );
      await api.discardDraft(draftKey);
      onDeleted?.(deletedName);
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
        <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
            <div>
              <h2 className="text-lg font-bold">
                {isEdit ? "Müşteri Bilgilerini Düzenle" : "Yeni Müşteri (Cari) Ekle"}
              </h2>
              <p className="text-xs text-slate-500">
                Girilen bilgiler elektrik kesintisine karşı anlık taslak olarak korunur.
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
              <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Ad Soyad *
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Örn: Ahmet Yılmaz"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Lakap / Kısa Tanım
                </label>
                <input
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="Örn: Köşedeki Ahmet Abi"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Telefon
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="05XX XXX XX XX"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    onClick={() => setShowContactsPicker(true)}
                    title="Google Rehberden Tek Tıkla Numara Seç"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    <BookUser className="h-4 w-4" /> + Rehber
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Adres / Daire
                </label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Örn: Güneş Apt. 3. Kat"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Borç Limiti (₺)
                </label>
                <input
                  type="text"
                  disabled={isEdit && isCashier}
                  value={creditLimitText}
                  onChange={(e) => setCreditLimitText(e.target.value)}
                  placeholder="1000,00"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums focus:border-blue-500 focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Vade / Hatırlatma (Gün)
                </label>
                <input
                  type="number"
                  min={0}
                  value={dueDaysText}
                  onChange={(e) => setDueDaysText(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {isEdit && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Durum
                  </label>
                  <select
                    disabled={isCashier}
                    value={status}
                    onChange={(e) => setStatus(e.target.value as CustomerStatus)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="aktif">Aktif</option>
                    <option value="kara_liste">Kara Liste</option>
                    <option value="arsiv">Arşiv</option>
                  </select>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                Not
              </label>
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Örn: Maaş günü ayın 15'i öder"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div>
                {isEdit && !isCashier && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDeleteCustomer()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Müşteriyi Sil
                  </button>
                )}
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
                className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {saving ? "Kaydediliyor..." : isEdit ? "Değişiklikleri Kaydet" : "Müşteriyi Kaydet"}
              </button>
              </div>
            </div>
          </form>
        </div>
      </div>

      {showContactsPicker && (
        <ContactsPickerModal
          customerName={fullName || editingCustomer?.full_name}
          onSelectPhone={(selectedPhone) => setPhone(selectedPhone)}
          onClose={() => setShowContactsPicker(false)}
        />
      )}
    </>
  );
}
