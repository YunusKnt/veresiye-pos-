import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Copy,
  MessageCircle,
  Phone,
  Search,
  Send,
  X,
} from "lucide-react";
import { formatKurusToTL } from "../lib/format";
import {
  buildWhatsAppReminderMessage,
  formatElapsedDuration,
  getCustomerElapsedDays,
  normalizeTurkishPhoneForWhatsApp,
  openWhatsAppWithText,
  type WhatsAppLanguage,
  type WhatsAppTargetMode,
} from "../lib/whatsapp";
import type { AppNotifyFn, CustomerBalance } from "../types/domain";

interface OverdueRemindersModalProps {
  shopName: string;
  customers: CustomerBalance[];
  onEditCustomer: (customer: CustomerBalance) => void;
  onNotify: AppNotifyFn;
  onClose: () => void;
}

export function OverdueRemindersModal({
  shopName,
  customers,
  onEditCustomer,
  onNotify,
  onClose,
}: OverdueRemindersModalProps) {
  const [lang, setLang] = useState<WhatsAppLanguage>("tr");
  const [mode, setMode] = useState<WhatsAppTargetMode>("chrome");
  const [onlyWithPhone, setOnlyWithPhone] = useState(true);
  const [sortBy, setSortBy] = useState<"balance" | "days">("balance");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sentIds, setSentIds] = useState<Record<string, boolean>>({});

  const overdueAll = useMemo(
    () =>
      customers.filter(
        (c) => c.status !== "arsiv" && c.balance_kurus > 0 && c.is_overdue
      ),
    [customers]
  );

  const withPhoneCount = useMemo(
    () => overdueAll.filter((c) => Boolean(normalizeTurkishPhoneForWhatsApp(c.phone))).length,
    [overdueAll]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("tr-TR");
    const list = overdueAll.filter((c) => {
      if (onlyWithPhone && !normalizeTurkishPhoneForWhatsApp(c.phone)) return false;
      if (q) {
        const hay = `${c.full_name} ${c.nickname} ${c.phone}`.toLocaleLowerCase("tr-TR");
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      if (sortBy === "days") {
        const da = getCustomerElapsedDays(a) ?? -1;
        const db = getCustomerElapsedDays(b) ?? -1;
        if (db !== da) return db - da;
      }
      return b.balance_kurus - a.balance_kurus;
    });
    return list;
  }, [overdueAll, onlyWithPhone, query, sortBy]);

  const activeCustomer = useMemo(() => {
    if (selectedId) {
      const found = filtered.find((c) => c.customer_id === selectedId);
      if (found) return found;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId]);

  const previewText = useMemo(() => {
    if (!activeCustomer) return "";
    return buildWhatsAppReminderMessage(shopName, activeCustomer, lang, { overdueMode: true });
  }, [activeCustomer, lang, shopName]);

  const handleSend = async (customer: CustomerBalance) => {
    setSelectedId(customer.customer_id);
    const text = buildWhatsAppReminderMessage(shopName, customer, lang, { overdueMode: true });
    if (mode === "app") {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        /* ignore clipboard errors */
      }
    }
    const ok = await openWhatsAppWithText(customer.phone, text, mode);
    if (!ok) {
      onNotify(`${customer.full_name} için geçerli bir telefon numarası kayıtlı değil.`, "error");
      return;
    }
    setSentIds((prev) => ({ ...prev, [customer.customer_id]: true }));
    onNotify(
      `${customer.full_name} için WhatsApp hatırlatma mesajı açıldı${
        mode === "app" ? " (metin panoya da kopyalandı)." : "."
      }`,
      "success"
    );
  };

  const handleCopyPreview = async () => {
    if (!previewText) return;
    try {
      await navigator.clipboard.writeText(previewText);
      onNotify("Hatırlatma mesajı panoya kopyalandı.", "info");
    } catch {
      onNotify("Pano kopyalaması başarısız oldu.", "error");
    }
  };

  const sentCount = Object.values(sentIds).filter(Boolean).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white">
              <MessageCircle className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold tracking-tight">
                Vadesi Geçenlere WhatsApp Hatırlatma
              </h2>
              <p className="text-xs text-slate-500">
                <strong>{overdueAll.length}</strong> vadesi geçen borçlu ·{" "}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {withPhoneCount}
                </strong>{" "}
                telefon kayıtlı
                {sentCount > 0 ? ` · ${sentCount} gönderildi ✓` : ""}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex flex-wrap items-center gap-2">
            {/* Language */}
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-bold dark:border-slate-700 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setLang("tr")}
                className={`rounded-md px-2.5 py-1 transition ${
                  lang === "tr"
                    ? "bg-emerald-600 text-white"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                🇹🇷 Türkçe
              </button>
              <button
                type="button"
                onClick={() => setLang("ar")}
                className={`rounded-md px-2.5 py-1 transition ${
                  lang === "ar"
                    ? "bg-emerald-600 text-white"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                🇸🇾 Arapça
              </button>
            </div>

            {/* Target */}
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-bold dark:border-slate-700 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setMode("chrome")}
                className={`rounded-md px-2.5 py-1 transition ${
                  mode === "chrome"
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                WhatsApp Web
              </button>
              <button
                type="button"
                onClick={() => setMode("app")}
                className={`rounded-md px-2.5 py-1 transition ${
                  mode === "app"
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                Uygulama
              </button>
            </div>

            {/* Phone Filter */}
            <button
              type="button"
              onClick={() => setOnlyWithPhone((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                onlyWithPhone
                  ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                  : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <Phone className="h-3.5 w-3.5" />
              {onlyWithPhone ? "Sadece Telefonu Olanlar" : "Tüm Vadesi Geçenler"}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Müşteri ara..."
                className="w-40 rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-2.5 text-xs focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "balance" | "days")}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="balance">En Yüksek Borç</option>
              <option value="days">En Uzun Süre Geçen</option>
            </select>
          </div>
        </div>

        {/* Main Content Split: Queue List + Live Message Preview */}
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
          {/* Customer Queue */}
          <div className="overflow-y-auto border-b border-slate-200 md:col-span-7 md:border-b-0 md:border-r dark:border-slate-800">
            {filtered.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                {onlyWithPhone && overdueAll.length > 0 ? (
                  <div className="space-y-2">
                    <p className="font-semibold text-slate-700 dark:text-slate-300">
                      Vadesi geçen müşterilerde kayıtlı telefon numarası bulunamadı.
                    </p>
                    <button
                      type="button"
                      onClick={() => setOnlyWithPhone(false)}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-700"
                    >
                      Tüm Vadesi Geçenleri Göster ({overdueAll.length})
                    </button>
                  </div>
                ) : (
                  "Vadesi geçmiş borçlu müşteri bulunmuyor."
                )}
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((c) => {
                  const hasPhone = Boolean(normalizeTurkishPhoneForWhatsApp(c.phone));
                  const days = getCustomerElapsedDays(c);
                  const isSent = Boolean(sentIds[c.customer_id]);
                  const isSelected = activeCustomer?.customer_id === c.customer_id;

                  return (
                    <li
                      key={c.customer_id}
                      onClick={() => setSelectedId(c.customer_id)}
                      className={`flex cursor-pointer items-center justify-between gap-2 px-4 py-3 transition ${
                        isSelected
                          ? "bg-emerald-50/70 dark:bg-emerald-950/30"
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-bold text-slate-900 dark:text-white">
                            {c.full_name}
                          </span>
                          {days !== null && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              <Clock className="h-2.5 w-2.5" />
                              ~{formatElapsedDuration(days, "tr")}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs">
                          <span className="font-bold tabular-nums text-rose-600 dark:text-rose-400">
                            {formatKurusToTL(c.balance_kurus)}
                          </span>
                          <span className="text-slate-300">•</span>
                          <span className="tabular-nums text-slate-500">
                            {hasPhone ? c.phone : "Telefon kayıtlı değil"}
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {hasPhone ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleSend(c);
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                              isSent
                                ? "border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                                : "bg-emerald-600 text-white hover:bg-emerald-700"
                            }`}
                          >
                            {isSent ? (
                              <>
                                <CheckCircle2 className="h-3.5 w-3.5" /> Gönderildi
                              </>
                            ) : (
                              <>
                                <Send className="h-3.5 w-3.5" /> Gönder
                              </>
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditCustomer(c);
                            }}
                            className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-bold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
                          >
                            + Numara Ekle
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Live Message Preview Panel */}
          <div className="flex flex-col justify-between bg-slate-50/70 p-4 md:col-span-5 dark:bg-slate-950/50">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Gönderilecek Mesaj Önizlemesi
                </span>
                {activeCustomer && (
                  <button
                    type="button"
                    onClick={() => void handleCopyPreview()}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    <Copy className="h-3 w-3" /> Kopyala
                  </button>
                )}
              </div>

              {activeCustomer ? (
                <div className="space-y-3">
                  <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
                    <div className="font-bold text-slate-800 dark:text-slate-100">
                      {activeCustomer.full_name}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      Güncel Borç:{" "}
                      <strong className="text-rose-600">
                        {formatKurusToTL(activeCustomer.balance_kurus)}
                      </strong>
                    </div>
                  </div>

                  <div
                    dir={lang === "ar" ? "rtl" : "ltr"}
                    className="whitespace-pre-line rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm leading-relaxed text-slate-800 shadow-xs dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-slate-100"
                  >
                    {previewText}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-400 dark:border-slate-700">
                  Önizleme için listeden bir müşteri seçin.
                </div>
              )}
            </div>

            <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
              Güvenlik gereği WhatsApp mesajları otomatik spam olarak değil, sizin onayınızla tek tıkla sohbet penceresinde hazır açılır; siz sadece <strong>Gönder</strong> tuşuna basarsınız.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
