import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookUser,
  Calendar,
  Edit3,
  Eye,
  FileSpreadsheet,
  FolderOpen,
  MessageCircle,
  MinusCircle,
  PlusCircle,
  Printer,
  Settings2,
  Trash2,
  UserCog,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatKurusToTL, parseTLInputToKurus } from "../lib/format";
import { exportCustomerStatementXlsx } from "../lib/exporter";
import { buildWhatsAppReminderMessage, openWhatsAppReminder, type WhatsAppLanguage, type WhatsAppTargetMode } from "../lib/whatsapp";
import {
  buildCustomerStatementDocument,
  compareEntriesAsc,
  filterEntriesForStatement,
  findLastPayment,
  printCustomerStatement,
  type ReportDocumentPayload,
  type StatementLanguage,
} from "../lib/printer";
import { ContactsPickerModal } from "./ContactsPickerModal";
import type {
  AppNotifyFn,
  CustomerBalance,
  LedgerEntryRecord,
  PaymentMethod,
  ShopSettings,
  UserSummary,
} from "../types/domain";

interface CustomerLedgerDrawerProps {
  shopId: string;
  shopName: string;
  shopSettings: ShopSettings | null;
  deviceId: string;
  activeUser: UserSummary;
  customer: CustomerBalance;
  refreshNonce: number;
  modalOpen: boolean;
  onClose: () => void;
  onEditCustomer: (customer: CustomerBalance) => void;
  onQuickDebt: (customerId: string) => void;
  onQuickCollection: (customerId: string) => void;
  onPrintReceipt: (entry: LedgerEntryRecord) => void;
  onChooseReceiptPrinter: () => void;
  onPreviewReport: (
    doc: ReportDocumentPayload,
    onExportExcel?: () => Promise<string | void>
  ) => void;
  onNotify: AppNotifyFn;
  onLedgerChanged: (reloadDrawer?: boolean) => void;
}

function formatDateAndTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: iso, time: "" };
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return { date: `${dd}.${mm}.${yyyy}`, time: `${hh}:${mi}` };
}

export function CustomerLedgerDrawer({
  shopId,
  shopName,
  shopSettings,
  deviceId,
  activeUser,
  customer,
  refreshNonce,
  modalOpen,
  onClose,
  onEditCustomer,
  onQuickDebt,
  onQuickCollection,
  onPrintReceipt,
  onChooseReceiptPrinter,
  onPreviewReport,
  onNotify,
  onLedgerChanged,
}: CustomerLedgerDrawerProps) {
  const [entries, setEntries] = useState<LedgerEntryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRowIdx, setSelectedRowIdx] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(80);
  const [showDeletedHistory, setShowDeletedHistory] = useState(false);

  // Instant inline quick-add bar (debt or collection right on the customer page!)
  const [quickAmount, setQuickAmount] = useState("");
  const [quickNote, setQuickNote] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);
  const quickAmountRef = useRef<HTMLInputElement | null>(null);
  const quickNoteRef = useRef<HTMLInputElement | null>(null);
  const quickSubmitLockRef = useRef(false);

  // Edit entry modal (triggered by `D` key or Düzenle button)
  const [editingEntry, setEditingEntry] = useState<LedgerEntryRecord | null>(null);
  const [editAmountText, setEditAmountText] = useState("");
  const [editNoteText, setEditNoteText] = useState("");
  const [editDateText, setEditDateText] = useState("");
  const [editTimeText, setEditTimeText] = useState("");
  const [editOrigDateTime, setEditOrigDateTime] = useState({ date: "", time: "" });
  const [editPaymentMethod, setEditPaymentMethod] = useState<PaymentMethod>("nakit");
  const [editSaving, setEditSaving] = useState(false);

  // PDF / Statement filter & language modal
  const [showPdfOptions, setShowPdfOptions] = useState(false);
  const [pdfLang, setPdfLang] = useState<StatementLanguage>("tr");
  const [pdfStartDate, setPdfStartDate] = useState("");
  const [pdfEndDate, setPdfEndDate] = useState("");
  const [pdfPreset, setPdfPreset] = useState<"all" | "1m" | "3m" | "5m" | "1y" | "lastpay" | "custom">("all");

  // WhatsApp language & target chooser (App vs Google Chrome)
  const [waLang, setWaLang] = useState<WhatsAppLanguage>("ar");
  const [showWaChooser, setShowWaChooser] = useState(false);

  // Quick phone picker straight from customer header
  const [showContactsPicker, setShowContactsPicker] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const rowRefs = useRef<Array<HTMLTableRowElement | null>>([]);

  const initialLoadedRef = useRef(false);

  const loadEntries = useCallback(async () => {
    if (!initialLoadedRef.current) {
      setLoading(true);
    }
    setError(null);
    try {
      const list = await api.listCustomerLedger(customer.customer_id);
      list.sort((a, b) => compareEntriesAsc(b, a));
      setEntries(list);
      initialLoadedRef.current = true;
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [customer.customer_id]);

  useEffect(() => {
    initialLoadedRef.current = false;
    setVisibleLimit(80);
    setSelectedRowIdx(0);
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }, [customer.customer_id]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries, refreshNonce]);

  // Visible rows: by default hide internal reversal/deleted pairs so the ledger is crystal clean
  const visibleEntries = useMemo(() => {
    if (showDeletedHistory) return entries;
    return entries.filter((e) => !e.is_voided && e.entry_type !== "iptal");
  }, [entries, showDeletedHistory]);

  // Cumulative totals computed from active (non-voided) entries
  const { totalAllDebt, totalAllCollection } = useMemo(() => {
    let debt = 0;
    let coll = 0;
    for (const e of entries) {
      if (e.is_voided || e.entry_type === "iptal") continue;
      if (e.signed_amount_kurus > 0) debt += e.signed_amount_kurus;
      else coll += -e.signed_amount_kurus;
    }
    return { totalAllDebt: debt, totalAllCollection: coll };
  }, [entries]);

  // Keep selectedRowIdx within bounds
  useEffect(() => {
    setSelectedRowIdx((prev) => {
      if (visibleEntries.length === 0) return 0;
      return Math.min(prev, visibleEntries.length - 1);
    });
  }, [visibleEntries.length]);

  // Yeni kayıt gelince en üst satırı seç: F8 yeni yazılan borcun fişini bassın.
  const newestEntryId = visibleEntries[0]?.id;
  useEffect(() => {
    setSelectedRowIdx(0);
  }, [newestEntryId]);

  const displayedEntries = useMemo(
    () => visibleEntries.slice(0, visibleLimit),
    [visibleEntries, visibleLimit]
  );

  useEffect(() => {
    if (selectedRowIdx >= visibleLimit - 15 && visibleLimit < visibleEntries.length) {
      setVisibleLimit((lim) => Math.min(lim + 100, visibleEntries.length));
    }
  }, [selectedRowIdx, visibleLimit, visibleEntries.length]);

  // Auto-scroll highlighted row into view when navigating with arrow keys!
  useEffect(() => {
    const el = rowRefs.current[selectedRowIdx];
    if (el) {
      el.scrollIntoView({ block: "nearest", behavior: "auto" });
    }
  }, [selectedRowIdx]);

  const openEditForEntry = useCallback((entry: LedgerEntryRecord) => {
    if (entry.is_voided || entry.entry_type === "iptal") return;
    if (activeUser.role !== "admin") {
      setError("Kayıt düzenleme yetkisi yalnızca İşletme Sahibi (Admin) hesabındadır.");
      return;
    }
    setEditingEntry(entry);
    setEditAmountText((Math.abs(entry.signed_amount_kurus) / 100).toFixed(2).replace(".", ","));
    setEditNoteText(
      entry.note
        .replace("[DÜZENLENDİ]", "")
        .replace("[DUZENLENDI]", "")
        .trim()
    );
    const d = new Date(entry.created_at);
    const localDate = Number.isNaN(d.getTime())
      ? entry.created_at.slice(0, 10)
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const localTime = Number.isNaN(d.getTime())
      ? "12:00"
      : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    setEditDateText(localDate);
    setEditTimeText(localTime);
    setEditOrigDateTime({ date: localDate, time: localTime });
    setEditPaymentMethod((entry.payment_method as PaymentMethod) || "nakit");
    setError(null);
  }, [activeUser.role]);

  const handleDeleteEntry = useCallback(
    async (entry: LedgerEntryRecord) => {
      if (entry.is_voided || entry.entry_type === "iptal") return;
      if (activeUser.role !== "admin") {
        setError("Kayıt silme yetkisi yalnızca İşletme Sahibi (Admin) hesabındadır.");
        return;
      }
      const amtText = formatKurusToTL(Math.abs(entry.signed_amount_kurus));
      const label = entry.signed_amount_kurus > 0 ? "borç" : "tahsilat";
      if (!window.confirm(`Bu ${amtText} tutarındaki ${label} kaydını silmek istediğinize emin misiniz?`)) {
        return;
      }
      setError(null);
      try {
        await api.voidLedgerEntry({
          shop_id: shopId,
          target_entry_id: entry.id,
          reason: "Kullanıcı tarafından silindi",
          actor_user_id: activeUser.id,
          device_id: deviceId,
        });
        setInfoMsg(`${amtText} tutarındaki kayıt silindi ve bakiye güncellendi.`);
        await loadEntries();
        onLedgerChanged();
      } catch (err) {
        setError(String(err));
      }
    },
    [activeUser.id, activeUser.role, deviceId, loadEntries, onLedgerChanged, shopId]
  );

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEntry) return;
    const newKurus = parseTLInputToKurus(editAmountText);
    if (!newKurus || newKurus <= 0) {
      setError("Geçerli bir tutar girin (ör: 150,00).");
      return;
    }
    setEditSaving(true);
    setError(null);
    try {
      let newCreatedAt: string | undefined;
      if (
        editDateText &&
        (editDateText !== editOrigDateTime.date || editTimeText !== editOrigDateTime.time)
      ) {
        const safeTime = /^\d{2}:\d{2}$/.test(editTimeText) ? editTimeText : "12:00";
        const parsed = new Date(`${editDateText}T${safeTime}:00`);
        if (Number.isNaN(parsed.getTime())) {
          setError("Lütfen geçerli bir tarih ve saat girin.");
          setEditSaving(false);
          return;
        }
        newCreatedAt = parsed.toISOString();
      }
      await api.editLedgerEntry({
        shop_id: shopId,
        target_entry_id: editingEntry.id,
        new_amount_kurus: newKurus,
        new_note: editNoteText.trim() || undefined,
        payment_method: editingEntry.signed_amount_kurus < 0 ? editPaymentMethod : undefined,
        new_created_at: newCreatedAt,
        actor_user_id: activeUser.id,
        device_id: deviceId,
      });
      setEditingEntry(null);
      setInfoMsg("Kayıt güncellendi ve 'Düzenlendi' olarak işaretlendi.");
      await loadEntries();
      onLedgerChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setEditSaving(false);
    }
  };

  // Instant inline quick debt or collection submission (0ms optimistic UI + non-blocking bg backup!)
  const handleQuickSubmit = async (kind: "borc" | "tahsilat") => {
    if (quickSubmitLockRef.current) return;
    const kurus = parseTLInputToKurus(quickAmount);
    if (!kurus || kurus <= 0) {
      setError("Lütfen geçerli bir tutar yazın (ör: 125 veya 125,50).");
      quickAmountRef.current?.focus();
      return;
    }
    quickSubmitLockRef.current = true;
    setQuickSaving(true);
    setError(null);
    try {
      const created =
        kind === "borc"
          ? await api.recordDebt({
              shop_id: shopId,
              customer_id: customer.customer_id,
              amount_kurus: kurus,
              note: quickNote.trim() || undefined,
              items: [],
              created_by: activeUser.id,
              device_id: deviceId,
            })
          : await api.recordCollection({
              shop_id: shopId,
              customer_id: customer.customer_id,
              amount_kurus: kurus,
              payment_method: "nakit",
              note: quickNote.trim() || undefined,
              created_by: activeUser.id,
              device_id: deviceId,
            });

      // Instant 0ms UI update: prepend new entry directly to top of list!
      setEntries((prev) => [created, ...prev]);
      setQuickAmount("");
      setQuickNote("");
      setSelectedRowIdx(0);
      setInfoMsg(
        kind === "borc"
          ? `+${formatKurusToTL(kurus)} borç anında kaydedildi.`
          : `-${formatKurusToTL(kurus)} tahsilat anında kaydedildi.`
      );
      // Üst özeti yenile ama defteri yeniden çekme (kayıt zaten listeye eklendi)
      onLedgerChanged(false);
      window.setTimeout(() => quickAmountRef.current?.focus(), 20);
    } catch (err) {
      setError(String(err));
    } finally {
      quickSubmitLockRef.current = false;
      setQuickSaving(false);
    }
  };

  const handleAssignPhoneFromContacts = async (selectedPhone: string) => {
    try {
      await api.updateCustomer({
        id: customer.customer_id,
        shop_id: shopId,
        full_name: customer.full_name,
        nickname: customer.nickname || undefined,
        phone: selectedPhone,
        address: customer.address || undefined,
        note: customer.note || undefined,
        credit_limit_kurus: customer.credit_limit_kurus,
        due_days: customer.due_days,
        status: customer.status,
        actor_user_id: activeUser.id,
      });
      setInfoMsg(`Telefon numarası kaydedildi: ${selectedPhone}`);
      onLedgerChanged();
    } catch (err) {
      setError(String(err));
    }
  };

  // F8: seçili satırın (yeni borç yazınca o satırın) fişini doğrudan yazdırır.
  const handlePrintReceipt = useCallback(() => {
    setError(null);
    if (quickSubmitLockRef.current) return;
    if (quickAmount.trim()) {
      setError("Yazdığınız tutar henüz kaydedilmedi. Önce Enter ile kaydedin, sonra F8'e basın.");
      return;
    }
    const entry = visibleEntries[selectedRowIdx];
    if (!entry || entry.is_voided || entry.entry_type === "iptal") {
      setError("Fiş için geçerli bir borç veya tahsilat satırı seçin.");
      return;
    }
    onPrintReceipt(entry);
  }, [quickAmount, visibleEntries, selectedRowIdx, onPrintReceipt]);

  const excelBusyRef = useRef(false);
  const handleExcel = useCallback(async () => {
    if (excelBusyRef.current) return;
    excelBusyRef.current = true;
    setError(null);
    setInfoMsg("Excel hazırlanıyor...");
    try {
      const path = await exportCustomerStatementXlsx(shopName, customer, visibleEntries, true);
      setInfoMsg(`Excel dosyası kaydedildi ve açılıyor.`);
      onNotify(`Excel ekstresi kaydedildi: ${customer.full_name}`, "success", path);
    } catch (err) {
      setError(`Excel oluşturulamadı: ${String(err)}`);
    } finally {
      excelBusyRef.current = false;
    }
  }, [shopName, customer, visibleEntries, onNotify]);

  // Full keyboard control inside Full-Screen Customer Ledger:
  // ArrowDown / ArrowUp / PageDown / PageUp / Home / End -> navigate ALL rows with smooth auto-scroll
  // D / d -> Edit selected entry
  // Delete -> Safely delete selected entry
  // + / Insert -> Quick Debt modal | - -> Quick Collection modal
  // F8 -> Fiş yazdır | F9 -> Excel (tutar kutusundayken de çalışır)
  // Backspace / Escape -> Return to main customer list
  // Pencereler kapanınca imleç tutar kutusuna döner (klavyeden devam edilebilsin).
  const anyOverlayOpen = modalOpen || !!editingEntry || showPdfOptions || showContactsPicker || showWaChooser;
  useEffect(() => {
    if (anyOverlayOpen) return;
    const id = window.setTimeout(() => quickAmountRef.current?.focus(), 30);
    return () => window.clearTimeout(id);
  }, [anyOverlayOpen]);

  useEffect(() => {
    if (modalOpen || editingEntry || showPdfOptions || showContactsPicker || showWaChooser) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName ?? "";
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (e.key === "Escape") {
        e.preventDefault();
        if (inInput) {
          (e.target as HTMLElement).blur();
        } else {
          onClose();
        }
        return;
      }

      if (e.key === "F8" || e.key === "F9") {
        e.preventDefault();
        if (e.repeat) return;
        if (e.key === "F8") handlePrintReceipt();
        else void handleExcel();
        return;
      }

      if (inInput) return;

      if (e.key === "ArrowDown" && visibleEntries.length > 0) {
        e.preventDefault();
        setSelectedRowIdx((i) => Math.min(i + 1, visibleEntries.length - 1));
      } else if (e.key === "ArrowUp" && visibleEntries.length > 0) {
        e.preventDefault();
        setSelectedRowIdx((i) => Math.max(i - 1, 0));
      } else if (e.key === "PageDown" && visibleEntries.length > 0) {
        e.preventDefault();
        setSelectedRowIdx((i) => Math.min(i + 10, visibleEntries.length - 1));
      } else if (e.key === "PageUp" && visibleEntries.length > 0) {
        e.preventDefault();
        setSelectedRowIdx((i) => Math.max(i - 10, 0));
      } else if (e.key === "Home" && visibleEntries.length > 0) {
        e.preventDefault();
        setSelectedRowIdx(0);
      } else if (e.key === "End" && visibleEntries.length > 0) {
        e.preventDefault();
        setSelectedRowIdx(visibleEntries.length - 1);
      } else if ((e.key === "d" || e.key === "D") && visibleEntries[selectedRowIdx]) {
        e.preventDefault();
        openEditForEntry(visibleEntries[selectedRowIdx]);
      } else if (e.key === "Delete" && visibleEntries[selectedRowIdx]) {
        e.preventDefault();
        void handleDeleteEntry(visibleEntries[selectedRowIdx]);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        onClose();
      } else if (e.key === "+" || e.key === "Insert") {
        e.preventDefault();
        onQuickDebt(customer.customer_id);
      } else if (e.key === "-") {
        e.preventDefault();
        onQuickCollection(customer.customer_id);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    modalOpen,
    editingEntry,
    showPdfOptions,
    showContactsPicker,
    visibleEntries,
    selectedRowIdx,
    onClose,
    onQuickDebt,
    onQuickCollection,
    openEditForEntry,
    handleDeleteEntry,
    handlePrintReceipt,
    handleExcel,
    customer.customer_id,
  ]);

  const handleWhatsApp = () => {
    if (!customer.phone || customer.phone.replace(/\D/g, "").length < 10) {
      setError(
        "WhatsApp hatırlatması için önce bu müşteriye telefon numarası ekleyin (+ Rehberden Numara Ekle)."
      );
      return;
    }
    setShowWaChooser(true);
  };

  const handleLaunchWhatsApp = async (mode: WhatsAppTargetMode) => {
    setShowWaChooser(false);
    // Masaüstü uygulaması mesajı bazen boş açar: metni panoya da koy, boşsa Ctrl+V yeter.
    if (mode === "app") {
      try {
        await navigator.clipboard.writeText(buildWhatsAppReminderMessage(shopName, customer, waLang));
        setInfoMsg("Mesaj panoya da kopyalandı; WhatsApp'ta kutu boşsa Ctrl+V yapın.");
      } catch {
        /* pano kullanılamazsa sessiz geç */
      }
    }
    const ok = await openWhatsAppReminder(shopName, customer, waLang, mode);
    if (!ok) {
      setError("WhatsApp açılamadı; telefon numarasını kontrol edin.");
    }
  };

  // Son tahsilat (ödeme) kaydı: "Son tahsilattan bu yana" seçeneği için
  const lastPayment = useMemo(() => findLastPayment(entries), [entries]);

  const applyQuickPdfRange = (preset: "all" | "1m" | "3m" | "5m" | "1y" | "lastpay") => {
    setPdfPreset(preset);
    if (preset === "all") {
      setPdfStartDate("");
      setPdfEndDate("");
      return;
    }
    if (preset === "lastpay") {
      // Son tahsilat gününden bugüne (tahsilat günü dahil)
      setPdfStartDate(lastPayment ? lastPayment.created_at.slice(0, 10) : "");
      setPdfEndDate("");
      return;
    }
    const end = new Date();
    const start = new Date();
    const months = preset === "1m" ? 1 : preset === "3m" ? 3 : preset === "5m" ? 5 : 12;
    start.setMonth(start.getMonth() - months);
    setPdfStartDate(start.toISOString().slice(0, 10));
    setPdfEndDate(end.toISOString().slice(0, 10));
  };

  const pdfFilteredCount = useMemo(
    () =>
      filterEntriesForStatement(visibleEntries, {
        startDate: pdfStartDate || undefined,
        endDate: pdfEndDate || undefined,
        sinceLastPayment: pdfPreset === "lastpay",
      }).length,
    [visibleEntries, pdfStartDate, pdfEndDate, pdfPreset]
  );

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Full-Screen Top Header */}
      <header className="border-b border-slate-200 bg-white px-5 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-100 px-3 py-2 text-xs font-bold hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <ArrowLeft className="h-4 w-4" /> Geri (Esc)
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-extrabold tracking-tight">{customer.full_name}</h2>
                {customer.nickname && (
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {customer.nickname}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-medium tabular-nums">
                  {customer.phone || "Telefon kayıtlı değil"}
                </span>
                <button
                  type="button"
                  onClick={() => setShowContactsPicker(true)}
                  className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  <BookUser className="h-3 w-3" />{" "}
                  {customer.phone ? "Rehberden Değiştir" : "+ Rehberden Numara Ekle"}
                </button>
                <span className="text-slate-300 dark:text-slate-700">|</span>
                <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                  Klavye: [↑↓] Gez · [D] Düzenle · [Del] Sil · [F2/F5/+] Borç · [F3/F6/-] Tahsilat · [F8] Fiş · [F9] Excel · [Esc/⌫] Geri
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex overflow-hidden rounded-lg border border-emerald-600">
              <button
                type="button"
                onClick={handleWhatsApp}
                className="inline-flex items-center gap-1 bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp ({waLang === "ar" ? "AR" : "TR"})
              </button>
              <button
                type="button"
                onClick={() => setWaLang((l) => (l === "ar" ? "tr" : "ar"))}
                title="WhatsApp dilini değiştir (Arapça / Türkçe)"
                className="bg-emerald-700 px-2 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-800"
              >
                {waLang === "ar" ? "TR?" : "AR?"}
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowPdfOptions(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Printer className="h-3.5 w-3.5" /> PDF / Ekstre (TR/AR)
            </button>

            <button
              type="button"
              onClick={() => void api.openPdfFolder()}
              title="PDF Klasörünü Aç (İndirilenler\VeresiyePro_PDFler)"
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
            >
              <FolderOpen className="h-3.5 w-3.5" /> PDF Klasörü
            </button>

            <button
              type="button"
              onClick={() => void handleExcel()}
              title="Excel'e aktar ve aç (F9)"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" /> Excel (F9)
            </button>

            <div className="inline-flex overflow-hidden rounded-lg border border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900">
              <button
                type="button"
                onClick={handlePrintReceipt}
                title="Seçili satırın fişini doğrudan yazdır (F8)"
                className="px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                80mm Fiş (F8)
              </button>
              <button
                type="button"
                onClick={onChooseReceiptPrinter}
                title="Fiş yazıcısını değiştir"
                aria-label="Fiş yazıcısını değiştir"
                className="border-l border-slate-300 px-1.5 py-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <Settings2 className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => onEditCustomer(customer)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <UserCog className="h-3.5 w-3.5" /> Profil
            </button>
          </div>
        </div>
      </header>

      {/* Instant Inline Quick-Add Bar (Zero-Friction Borç / Tahsilat) */}
      <div className="border-b border-slate-200 bg-slate-100/80 px-5 py-3 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2">
          <input
            ref={quickAmountRef}
            data-autofocus="drawer-amount"
            autoFocus
            type="text"
            value={quickAmount}
            onChange={(e) => setQuickAmount(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (quickAmount.trim()) quickNoteRef.current?.focus();
                return;
              }
              // Kutu boşken Veresiye 5 tuşları burada da çalışır (fareyle başka yere tıklamaya gerek yok).
              if (quickAmount.trim() !== "") return;
              const n = visibleEntries.length;
              const sel = visibleEntries[selectedRowIdx];
              const handled = () => {
                e.preventDefault();
                e.stopPropagation();
              };
              if (e.key === "ArrowDown" && n > 0) {
                handled();
                setSelectedRowIdx((i) => Math.min(i + 1, n - 1));
              } else if (e.key === "ArrowUp" && n > 0) {
                handled();
                setSelectedRowIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === "PageDown" && n > 0) {
                handled();
                setSelectedRowIdx((i) => Math.min(i + 10, n - 1));
              } else if (e.key === "PageUp" && n > 0) {
                handled();
                setSelectedRowIdx((i) => Math.max(i - 10, 0));
              } else if (e.key === "Home" && n > 0) {
                handled();
                setSelectedRowIdx(0);
              } else if (e.key === "End" && n > 0) {
                handled();
                setSelectedRowIdx(n - 1);
              } else if ((e.key === "d" || e.key === "D") && sel) {
                handled();
                openEditForEntry(sel);
              } else if (e.key === "Delete" && sel) {
                handled();
                void handleDeleteEntry(sel);
              } else if (e.key === "+" || e.key === "Insert") {
                handled();
                onQuickDebt(customer.customer_id);
              } else if (e.key === "-") {
                handled();
                onQuickCollection(customer.customer_id);
              }
            }}
            placeholder="Tutar yaz (ör: 250) → Enter: Açıklama"
            className="w-64 rounded-xl border-2 border-slate-300 bg-white px-3 py-2 text-sm font-bold tabular-nums focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
          <input
            ref={quickNoteRef}
            type="text"
            value={quickNote}
            onChange={(e) => setQuickNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleQuickSubmit("borc");
              }
            }}
            placeholder="Açıklama (isteğe bağlı) → Enter: Borç Kaydet"
            className="min-w-[200px] flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
          <button
            type="button"
            disabled={quickSaving}
            onClick={() => void handleQuickSubmit("borc")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
          >
            <PlusCircle className="h-4 w-4" /> + Borç Yaz
          </button>
          <button
            type="button"
            disabled={quickSaving}
            onClick={() => void handleQuickSubmit("tahsilat")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <MinusCircle className="h-4 w-4" /> - Tahsilat Al
          </button>

          <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-slate-500">
            <input
              type="checkbox"
              checked={showDeletedHistory}
              onChange={(e) => setShowDeletedHistory(e.target.checked)}
              className="rounded border-slate-300"
            />
            Silinen / Eski kayıtları göster
          </label>
        </div>

        {(error || infoMsg) && (
          <div className="mx-auto mt-2 max-w-7xl">
            {error && (
              <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs text-red-700">
                {error}
              </div>
            )}
            {infoMsg && !error && (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800">
                {infoMsg}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Full-Screen Side-by-Side Ledger Table (Borç RED column | Tahsilat GREEN column) */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto max-w-7xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          {loading ? (
            <div className="p-10 text-center text-sm text-slate-500">Hareketler yükleniyor...</div>
          ) : visibleEntries.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Henüz borç veya tahsilat kaydı yok. Yukarıdan tutar yazıp Enter&apos;a basarak hemen ekleyebilirsiniz.
            </div>
          ) : (
            <>
            <table className="w-full border-collapse text-left text-sm">
              <thead className="sticky top-0 z-10 border-b-2 border-slate-200 bg-slate-100 text-xs font-bold uppercase tracking-wide text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                <tr>
                  <th className="w-44 px-4 py-3">Tarih &amp; Saat</th>
                  <th className="w-36 px-3 py-3">Tür</th>
                  <th className="px-3 py-3">Açıklama / Not</th>
                  <th className="w-40 px-4 py-3 text-right text-rose-700 dark:text-rose-400">
                    Borç (₺)
                  </th>
                  <th className="w-40 px-4 py-3 text-right text-emerald-700 dark:text-emerald-400">
                    Tahsilat (₺)
                  </th>
                  <th className="w-36 px-4 py-3 text-right">İşlem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {displayedEntries.map((entry, idx) => {
                  const isSelected = idx === selectedRowIdx;
                  const dt = formatDateAndTime(entry.created_at);
                  const isDebt = entry.signed_amount_kurus > 0;
                  const isEdited =
                    entry.note.includes("[DÜZENLENDİ]") || entry.note.includes("[DUZENLENDI]");
                  const cleanNote = entry.note
                    .replace("[DÜZENLENDİ]", "")
                    .replace("[DUZENLENDI]", "")
                    .trim();
                  const canModify =
                    entry.entry_type !== "iptal" &&
                    !entry.is_voided &&
                    activeUser.role === "admin";

                  return (
                    <tr
                      key={entry.id}
                      ref={(el) => {
                        rowRefs.current[idx] = el;
                      }}
                      onClick={() => setSelectedRowIdx(idx)}
                      onDoubleClick={() => canModify && openEditForEntry(entry)}
                      className={`cursor-pointer transition ${
                        entry.is_voided || entry.entry_type === "iptal"
                          ? "bg-slate-50/70 opacity-55 line-through dark:bg-slate-950/40"
                          : isSelected
                          ? "bg-blue-50 ring-2 ring-inset ring-blue-500 dark:bg-blue-950/60 dark:ring-blue-400"
                          : idx % 2 === 1
                          ? "bg-slate-50/40 hover:bg-slate-100/70 dark:bg-slate-900/40 dark:hover:bg-slate-800/40"
                          : "hover:bg-slate-100/70 dark:hover:bg-slate-800/40"
                      }`}
                    >
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                          {dt.date}
                        </span>
                        {dt.time && (
                          <span className="ml-2 rounded bg-slate-200/80 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {dt.time}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`rounded-md px-2 py-0.5 text-xs font-bold ${
                              entry.entry_type === "borc"
                                ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"
                                : entry.entry_type === "tahsilat"
                                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                : entry.entry_type === "iptal"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300"
                            }`}
                          >
                            {entry.entry_type === "borc"
                              ? "Borç"
                              : entry.entry_type === "tahsilat"
                              ? "Tahsilat"
                              : entry.entry_type === "devir"
                              ? "Devir"
                              : entry.entry_type === "iptal"
                              ? "İptal"
                              : "Yuvarlama"}
                          </span>
                          {isEdited && (
                            <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900 dark:bg-amber-900/60 dark:text-amber-200">
                              Düzenlendi
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-3 text-slate-700 dark:text-slate-300">
                        <div>{cleanNote || <span className="text-slate-400">—</span>}</div>
                        {entry.items.length > 0 && (
                          <div className="mt-1 text-xs text-slate-500">
                            {entry.items.map((it) => `${it.quantity}× ${it.product_name}`).join(", ")}
                          </div>
                        )}
                      </td>

                      {/* Dedicated RED Debt Column */}
                      <td className="px-4 py-3 text-right font-extrabold tabular-nums text-rose-600 dark:text-rose-400">
                        {isDebt ? formatKurusToTL(entry.signed_amount_kurus) : ""}
                      </td>

                      {/* Dedicated GREEN Collection Column */}
                      <td className="px-4 py-3 text-right font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400">
                        {!isDebt ? formatKurusToTL(-entry.signed_amount_kurus) : ""}
                      </td>

                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {canModify ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditForEntry(entry);
                              }}
                              title="Düzenle (D tuşu)"
                              className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
                            >
                              <Edit3 className="h-3 w-3" /> D
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteEntry(entry);
                              }}
                              title="Sil (Delete tuşu)"
                              className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                            >
                              <Trash2 className="h-3 w-3" /> Sil
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {entry.is_voided ? "Silindi" : ""}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visibleLimit < visibleEntries.length && (
              <div className="flex items-center justify-center gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-900/60">
                <span className="text-xs text-slate-500">
                  İlk <strong>{displayedEntries.length}</strong> / {visibleEntries.length} kayıt gösteriliyor
                </span>
                <button
                  type="button"
                  onClick={() => setVisibleLimit((lim) => lim + 200)}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
                >
                  +200 Kayıt Daha Göster
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleLimit(visibleEntries.length)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
                >
                  Tümünü Göster
                </button>
              </div>
            )}
            </>
          )}
        </div>
      </div>

      {/* Veresiye 5 Style Bottom Summary Bar (All-Time Debt | All-Time Collection | Current Balance | Count) */}
      <footer className="border-t-2 border-slate-200 bg-white px-5 py-3 shadow-inner dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-6">
            <div>
              <div className="text-[11px] font-bold uppercase text-slate-500">
                Tüm Zamanlar Borç (T. Borç)
              </div>
              <div className="text-lg font-extrabold tabular-nums text-rose-600 dark:text-rose-400">
                {formatKurusToTL(totalAllDebt)}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-bold uppercase text-slate-500">
                Tüm Zamanlar Tahsilat (T. Alacak)
              </div>
              <div className="text-lg font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400">
                {formatKurusToTL(totalAllCollection)}
              </div>
            </div>

            <div className="rounded-xl border-2 border-blue-200 bg-blue-50 px-4 py-1.5 dark:border-blue-800 dark:bg-blue-950/40">
              <div className="text-[11px] font-bold uppercase text-blue-700 dark:text-blue-300">
                Güncel Bakiye
              </div>
              <div className="text-xl font-black tabular-nums text-blue-900 dark:text-white">
                {formatKurusToTL(customer.balance_kurus)}
              </div>
            </div>
          </div>

          <div className="text-xs font-semibold text-slate-500">
            Toplam Kayıt: <strong className="tabular-nums">{visibleEntries.length}</strong>
          </div>
        </div>
      </footer>

      {/* Edit Ledger Entry Modal (D Key) */}
      {editingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold">
                  {editingEntry.signed_amount_kurus > 0 ? "Borç Kaydını Düzenle" : "Tahsilat Kaydını Düzenle"}
                </h3>
                <p className="text-xs text-slate-500">
                  Kaydedildiğinde satır üzerinde <strong>&quot;Düzenlendi&quot;</strong> etiketi görünür.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingEntry(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveEdit(e)} className="space-y-4 p-5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Yeni Tutar (₺) *
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={editAmountText}
                  onChange={(e) => setEditAmountText(e.target.value)}
                  className="w-full rounded-lg border-2 border-blue-500 bg-white px-3 py-2 text-lg font-bold tabular-nums focus:outline-none dark:bg-slate-950"
                />
              </div>
              {editingEntry.signed_amount_kurus < 0 && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Ödeme Yöntemi
                  </label>
                  <select
                    value={editPaymentMethod}
                    onChange={(e) => setEditPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="nakit">Nakit</option>
                    <option value="kart">Kart</option>
                    <option value="havale">Havale / EFT</option>
                  </select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    İşlem Tarihi
                  </label>
                  <input
                    type="date"
                    required
                    value={editDateText}
                    onChange={(e) => setEditDateText(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Saat
                  </label>
                  <input
                    type="time"
                    value={editTimeText}
                    onChange={(e) => setEditTimeText(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Açıklama / Not
                </label>
                <input
                  type="text"
                  value={editNoteText}
                  onChange={(e) => setEditNoteText(e.target.value)}
                  placeholder="Örn: Yanlış tutar düzeltildi"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingEntry(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700"
                >
                  Vazgeç
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="rounded-lg bg-blue-600 px-5 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {editSaving ? "Kaydediliyor..." : "Değişikliği Kaydet"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PDF / Statement Date Range & Language Modal */}
      {showPdfOptions && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Calendar className="h-5 w-5 text-blue-600" />
                <h3 className="text-base font-bold">PDF Ekstre Seçenekleri</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowPdfOptions(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4 p-5">
              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-600 dark:text-slate-300">
                  Ekstre Dili
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPdfLang("tr")}
                    className={`rounded-xl border-2 px-3 py-2.5 text-xs font-bold ${
                      pdfLang === "tr"
                        ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200"
                        : "border-slate-200 dark:border-slate-700"
                    }`}
                  >
                    🇹🇷 Türkçe (Soldan Sağa)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfLang("ar")}
                    className={`rounded-xl border-2 px-3 py-2.5 text-xs font-bold ${
                      pdfLang === "ar"
                        ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200"
                        : "border-slate-200 dark:border-slate-700"
                    }`}
                  >
                    🇸🇾 العربية (Arapça · 1234 Rakamlı)
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-600 dark:text-slate-300">
                  Tarih Aralığı (Boş bırakılırsa tüm kayıtlar)
                </label>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {(
                    [
                      ["all", "Tümü"],
                      ["1m", "Son 1 Ay"],
                      ["3m", "Son 3 Ay"],
                      ["5m", "Son 5 Ay"],
                      ["1y", "Son 1 Yıl"],
                      ["lastpay", "Son Tahsilattan Bu Yana"],
                    ] as const
                  ).map(([key, lbl]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => applyQuickPdfRange(key)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                        pdfPreset === key
                          ? "bg-blue-600 text-white"
                          : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="mb-0.5 text-[11px] text-slate-500">Başlangıç</div>
                    <input
                      type="date"
                      value={pdfStartDate}
                      onChange={(e) => {
                        setPdfStartDate(e.target.value);
                        setPdfPreset("custom");
                      }}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <div className="mb-0.5 text-[11px] text-slate-500">Bitiş</div>
                    <input
                      type="date"
                      value={pdfEndDate}
                      onChange={(e) => {
                        setPdfEndDate(e.target.value);
                        setPdfPreset("custom");
                      }}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </div>
                {pdfPreset === "lastpay" && (
                  <div
                    className={`mb-2 rounded-lg border px-3 py-2 text-[11px] font-bold ${
                      lastPayment
                        ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                        : "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                    }`}
                  >
                    {lastPayment
                      ? `Son tahsilat: ${new Date(lastPayment.created_at).toLocaleString("tr-TR", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })} · ${formatKurusToTL(-lastPayment.signed_amount_kurus)} (aynı gün önceki borçlar hariç tutulur)`
                      : "Bu müşterinin kayıtlı tahsilatı yok; tüm kayıtlar listelenir."}
                  </div>
                )}
                <div className="mt-2 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                  Seçilen aralıkta <strong>{pdfFilteredCount}</strong> hareket bulundu.
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPdfOptions(false)}
                  className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700"
                >
                  Vazgeç
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPdfOptions(false);
                    const doc = buildCustomerStatementDocument(shopName, customer, visibleEntries, {
                      language: pdfLang,
                      startDate: pdfStartDate || undefined,
                      endDate: pdfEndDate || undefined,
                      highlightLastPayment: pdfPreset === "lastpay",
                      sinceLastPayment: pdfPreset === "lastpay",
                      shopSettings,
                    });
                    onPreviewReport(doc, () =>
                      exportCustomerStatementXlsx(shopName, customer, visibleEntries, false)
                    );
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <Eye className="h-3.5 w-3.5" /> Anında Önizle
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setShowPdfOptions(false);
                    setInfoMsg("PDF hazırlanıyor...");
                    try {
                      const savedPath = await printCustomerStatement(
                        shopName,
                        customer,
                        visibleEntries,
                        "a4",
                        {
                          language: pdfLang,
                          startDate: pdfStartDate || undefined,
                          endDate: pdfEndDate || undefined,
                          highlightLastPayment: pdfPreset === "lastpay",
                          sinceLastPayment: pdfPreset === "lastpay",
                          shopSettings,
                        },
                        false
                      );
                      setInfoMsg("PDF İndirilenler klasörüne kaydedildi.");
                      onNotify(`Müşteri PDF ekstresi kaydedildi: ${customer.full_name}`, "success", savedPath);
                    } catch (err) {
                      setError(`PDF oluşturulamadı: ${String(err)}`);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700"
                >
                  <Printer className="h-3.5 w-3.5" /> PDF İndir
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* WhatsApp Target Chooser Modal (Desktop App vs Google Chrome — Never Edge!) */}
      {showWaChooser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-bold">WhatsApp Nasıl Açılsın?</h3>
              <button
                type="button"
                onClick={() => setShowWaChooser(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Mesaj Dili:{" "}
              <button
                type="button"
                onClick={() => setWaLang((l) => (l === "ar" ? "tr" : "ar"))}
                className="rounded bg-slate-100 px-2 py-0.5 font-bold text-slate-800 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
              >
                {waLang === "ar" ? "🇸🇾 Arapça (Varsayılan — Değiştir)" : "🇹🇷 Türkçe (Değiştir)"}
              </button>
            </p>
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => void handleLaunchWhatsApp("app")}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-700"
              >
                <MessageCircle className="h-4 w-4" /> WhatsApp Masaüstü Uygulaması
              </button>
              <button
                type="button"
                onClick={() => void handleLaunchWhatsApp("chrome")}
                className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-blue-600 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-800 hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-200"
              >
                WhatsApp Web (Google Chrome)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Google Contacts Phone Picker straight from Customer Header */}
      {showContactsPicker && (
        <ContactsPickerModal
          customerName={customer.full_name}
          onSelectPhone={(p) => void handleAssignPhoneFromContacts(p)}
          onClose={() => setShowContactsPicker(false)}
        />
      )}
    </div>
  );
}
