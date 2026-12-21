import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  BarChart3,
  BookOpen,
  Cloud,
  CloudOff,
  DatabaseBackup,
  DownloadCloud,
  FileUp,
  KeyRound,
  Lock,
  LogOut,
  MinusCircle,
  Moon,
  PieChart,
  PlusCircle,
  ShieldCheck,
  Search,
  Smartphone,
  Sun,
  UserPlus,
} from "lucide-react";
import { api } from "./lib/api";
import { formatDateTR, formatKurusToTL } from "./lib/format";
import { checkForAppUpdate, type AvailableUpdateInfo } from "./lib/updater";
import { getReceiptPrinter, printEntryReceipt, setReceiptPrinter } from "./lib/receipt";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { DashboardCards } from "./components/DashboardCards";
import { CustomerModal, type CustomerDraftPayload } from "./components/CustomerModal";
import { DebtModal, type DebtDraftPayload } from "./components/DebtModal";
import { CollectionModal, type CollectionDraftPayload } from "./components/CollectionModal";
import { CustomerLedgerDrawer } from "./components/CustomerLedgerDrawer";
import { LoginScreen } from "./components/LoginScreen";
import { SyncSettingsModal } from "./components/SyncSettingsModal";
import { ImportWizardModal } from "./components/ImportWizardModal";
import { ReportsModal } from "./components/ReportsModal";
import { UpdateModal, CURRENT_APP_VERSION } from "./components/UpdateModal";
import { BackupRestoreModal } from "./components/BackupRestoreModal";
import { ReceiptPrinterModal } from "./components/ReceiptPrinterModal";
import { MobileAccessModal } from "./components/MobileAccessModal";
import { listen } from "@tauri-apps/api/event";
import { SecurityModal } from "./components/SecurityModal";
import { StatisticsModal } from "./components/StatisticsModal";
import type {
  AuthSessionView,
  CustomerBalance,
  CustomerFilter,
  DashboardSummary,
  DraftRecord,
  LedgerEntryRecord,
  SessionContext,
  SyncStatusInfo,
} from "./types/domain";

type ActiveModal =
  | { kind: "none" }
  | { kind: "debt"; customerId?: string | null; draft?: DebtDraftPayload | null }
  | { kind: "collection"; customerId?: string | null; draft?: CollectionDraftPayload | null }
  | { kind: "customer"; editing: CustomerBalance | null; draft?: CustomerDraftPayload | null }
  | { kind: "sync_settings" }
  | { kind: "import_wizard" }
  | { kind: "backup_restore" }
  | { kind: "update_center" }
  | { kind: "reports" }
  | { kind: "statistics" }
  | { kind: "mobile_access" }
  | { kind: "security" }
  | { kind: "receipt_printer"; entry: LedgerEntryRecord | null };

type CustomerSortKey =
  | "last_tx_desc"
  | "balance_desc"
  | "balance_asc"
  | "name_asc"
  | "name_desc";

function normalizeTr(input: string): string {
  return input
    .replace(/[İIı]/g, "i")
    .replace(/[Ğğ]/g, "g")
    .replace(/[Üü]/g, "u")
    .replace(/[Şş]/g, "s")
    .replace(/[Öö]/g, "o")
    .replace(/[Çç]/g, "c")
    .toLowerCase();
}

const FILTER_TABS: Array<{ id: CustomerFilter; label: string }> = [
  { id: "aktif", label: "Aktif Cariler" },
  { id: "borclular", label: "Borçlular" },
  { id: "limit_asan", label: "Limiti Aşanlar" },
  { id: "vadesi_gecen", label: "Vadesi Geçenler" },
  { id: "kara_liste", label: "Kara Liste" },
  { id: "arsiv", label: "Arşiv" },
];

export function App() {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const customerRowRefs = useRef<Array<HTMLTableRowElement | null>>([]);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return window.localStorage.getItem("veresiye_theme") === "dark";
  });
  const [sessionCtx, setSessionCtx] = useState<SessionContext | null>(null);
  const [authSession, setAuthSession] = useState<AuthSessionView | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [syncStatus, setSyncStatus] = useState<SyncStatusInfo | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [customers, setCustomers] = useState<CustomerBalance[]>([]);
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);

  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<CustomerFilter>("aktif");
  const [sortBy, setSortBy] = useState<CustomerSortKey>("last_tx_desc");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [modal, setModal] = useState<ActiveModal>({ kind: "none" });
  const [drawerCustomerId, setDrawerCustomerId] = useState<string | null>(null);
  const [ledgerRefreshNonce, setLedgerRefreshNonce] = useState(0);

  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdateInfo | null>(null);

  const [lastBackupTime, setLastBackupTime] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add("dark");
      window.localStorage.setItem("veresiye_theme", "dark");
    } else {
      root.classList.remove("dark");
      window.localStorage.setItem("veresiye_theme", "light");
    }
  }, [darkMode]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3500);
  }, []);

  // Fiş sonucu müşteri defterinin üstünde de görünsün diye ayrı, sabit bir bildirim.
  const [receiptNotice, setReceiptNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const receiptNoticeTimer = useRef<number | undefined>(undefined);
  const receiptBusyRef = useRef(false);
  // Ana ekranda az önce yazılan kayıt: F8 bunun fişini basar.
  const lastEntryRef = useRef<LedgerEntryRecord | null>(null);

  const showReceiptNotice = useCallback((ok: boolean, text: string) => {
    window.clearTimeout(receiptNoticeTimer.current);
    setReceiptNotice({ ok, text });
    receiptNoticeTimer.current = window.setTimeout(() => setReceiptNotice(null), ok ? 4000 : 8000);
  }, []);

  /** Fişi doğrudan basar; yazıcı seçilmemişse ya da artık yoksa önce yazıcıyı seçtirir. */
  const requestReceipt = useCallback(
    async (entry: LedgerEntryRecord) => {
      if (receiptBusyRef.current) return;
      receiptBusyRef.current = true;
      try {
        const printer = getReceiptPrinter();
        const installed = await api.listPrinters();
        if (!printer || !installed.some((p) => p.name === printer)) {
          setModal({ kind: "receipt_printer", entry });
          return;
        }
        showReceiptNotice(true, await printEntryReceipt(sessionCtx?.shop_name ?? "", entry, printer));
      } catch (err) {
        showReceiptNotice(false, `Fiş yazdırılamadı: ${String(err)}`);
      } finally {
        receiptBusyRef.current = false;
      }
    },
    [sessionCtx?.shop_name, showReceiptNotice]
  );

  const openCustomerPage = useCallback((customerId: string) => {
    searchInputRef.current?.blur();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setDrawerCustomerId(customerId);
  }, []);

  const focusSearchBox = useCallback(() => {
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
  }, []);

  const refreshData = useCallback(
    async (shopId: string, activeFilter: CustomerFilter) => {
      const [st, s, list, d] = await Promise.all([
        api.getSyncStatus(shopId),
        api.getDashboardSummary(shopId),
        api.listCustomersWithBalances(shopId, "", activeFilter),
        api.listRecoverableDrafts(),
      ]);
      setSyncStatus(st);
      setSummary(s);
      setCustomers(list);
      setDrafts(d);
    },
    []
  );

  // Instant 0ms client-side search + sort (zero SQLite lag while typing!)
  const sortedCustomers = useMemo(() => {
    const q = normalizeTr(searchQuery.trim());
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const arr = tokens.length === 0
      ? [...customers]
      : customers.filter((c) => {
          const hay = normalizeTr(
            `${c.full_name} ${c.nickname} ${c.phone} ${c.address} ${c.note}`
          );
          return tokens.every((tok) => hay.includes(tok));
        });
    arr.sort((a, b) => {
      switch (sortBy) {
        case "last_tx_desc": {
          const ta = a.last_tx_at ?? "";
          const tb = b.last_tx_at ?? "";
          if (tb !== ta) return tb.localeCompare(ta);
          return b.balance_kurus - a.balance_kurus;
        }
        case "balance_desc":
          return b.balance_kurus - a.balance_kurus || a.full_name.localeCompare(b.full_name, "tr");
        case "balance_asc":
          return a.balance_kurus - b.balance_kurus || a.full_name.localeCompare(b.full_name, "tr");
        case "name_asc":
          return a.full_name.localeCompare(b.full_name, "tr");
        case "name_desc":
          return b.full_name.localeCompare(a.full_name, "tr");
        default:
          return 0;
      }
    });
    return arr;
  }, [customers, searchQuery, sortBy]);

  useEffect(() => {
    Promise.all([api.getSessionContext(), api.restoreCachedSession()])
      .then(async ([ctx, cached]) => {
        setSessionCtx(ctx);
        setAuthSession(cached);
        if (cached) {
          await refreshData(ctx.shop_id, "aktif");
        }
      })
      .catch((err) => setError(String(err)))
      .finally(() => setAuthChecked(true));

    // Silent startup check for online updates (Tauri v2 Updater)
    void checkForAppUpdate().then((upd) => {
      if (upd) setAvailableUpdate(upd);
    });
  }, [refreshData]);

  const activeShopId = sessionCtx?.shop_id ?? null;
  const activeSessionId = authSession?.session_id ?? null;

  useEffect(() => {
    if (!activeShopId || !activeSessionId) return;
    void refreshData(activeShopId, filter).catch((err) => setError(String(err)));
  }, [activeShopId, activeSessionId, filter, refreshData]);

  // PIN / şifre hâlâ ilk kurulumdaki gibiyse düğme uyarı rengiyle görünür.
  const [weakLogin, setWeakLogin] = useState(false);
  const activeUserIdForPin = authSession?.user.id ?? null;
  const checkWeakLogin = useCallback(() => {
    if (!activeUserIdForPin) return;
    Promise.all([api.isDefaultPin(activeUserIdForPin), api.anyDefaultPassword()])
      .then(([p, w]) => setWeakLogin(p || w))
      .catch(() => setWeakLogin(false));
  }, [activeUserIdForPin]);
  useEffect(checkWeakLogin, [checkWeakLogin]);

  // Telefondan yazılan kayıt bu ekrana da hemen yansısın.
  const reloadAllRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!activeShopId) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen("mobile-data-changed", () => {
      void reloadAllRef.current?.();
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [activeShopId]);

  // Keep selectedIndex within bounds whenever sortedCustomers changes
  useEffect(() => {
    setSelectedIndex((prev) => {
      if (sortedCustomers.length === 0) return 0;
      return Math.min(prev, sortedCustomers.length - 1);
    });
  }, [sortedCustomers.length]);

  // Başka müşteriye geçilince "az önce yazılan" kayıt unutulur (yanlış kişinin fişi çıkmasın).
  useEffect(() => {
    lastEntryRef.current = null;
  }, [searchQuery, selectedIndex, drawerCustomerId, filter, sortBy]);

  // Smoothly scroll highlighted customer row into view when using ↑ / ↓ keys!
  useEffect(() => {
    if (!drawerCustomerId && modal.kind === "none") {
      customerRowRefs.current[selectedIndex]?.scrollIntoView({
        block: "nearest",
        behavior: "auto",
      });
    }
  }, [selectedIndex, drawerCustomerId, modal.kind]);

  // ALWAYS keep search box active on main screen (zero-mouse flow)
  useEffect(() => {
    if (authSession && modal.kind === "none" && !drawerCustomerId) {
      focusSearchBox();
    }
  }, [authSession, modal.kind, drawerCustomerId, focusSearchBox]);

  // Global keyboard navigation on main screen — works EVEN WHEN search box is empty or focused!
  useEffect(() => {
    if (!authSession || modal.kind !== "none" || drawerCustomerId) return;

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const activeEl = document.activeElement;
      const isSearchFocused = activeEl === searchInputRef.current;
      const tag = activeEl?.tagName ?? "";

      // Arrow keys & Enter ALWAYS navigate and open the customer list (even when search box is empty!)
      if (e.key === "ArrowDown" && sortedCustomers.length > 0 && tag !== "SELECT") {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, sortedCustomers.length - 1));
        return;
      }
      if (e.key === "ArrowUp" && sortedCustomers.length > 0 && tag !== "SELECT") {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Enter" && sortedCustomers[selectedIndex] && (isSearchFocused || tag !== "BUTTON")) {
        if (tag !== "SELECT" && tag !== "TEXTAREA") {
          e.preventDefault();
          openCustomerPage(sortedCustomers[selectedIndex].customer_id);
          return;
        }
      }

      // If focus drifted away from search box and user types any letter/number, route straight to search box
      if (!isSearchFocused && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
        if (e.key.length === 1) {
          searchInputRef.current?.focus();
        }
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [authSession, modal.kind, drawerCustomerId, sortedCustomers, selectedIndex]);

  const activeUser = authSession?.user ?? null;

  const drawerCustomer = useMemo(
    () => sortedCustomers.find((c) => c.customer_id === drawerCustomerId) ?? null,
    [sortedCustomers, drawerCustomerId]
  );

  const highlightedCustomer = sortedCustomers[selectedIndex] ?? sortedCustomers[0] ?? null;

  const shortcutHandlers = useMemo(
    () => ({
      onFocusSearch: () => {
        if (!authSession) return;
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      },
      onQuickDebt: () => {
        if (!authSession) return;
        if (sortedCustomers.length === 0) {
          setModal({ kind: "customer", editing: null });
          return;
        }
        setModal({
          kind: "debt",
          customerId: drawerCustomerId ?? highlightedCustomer?.customer_id,
        });
      },
      onQuickCollection: () => {
        if (!authSession || sortedCustomers.length === 0) return;
        setModal({
          kind: "collection",
          customerId: drawerCustomerId ?? highlightedCustomer?.customer_id,
        });
      },
      onNewCustomer: () => {
        if (!authSession) return;
        setModal({ kind: "customer", editing: null });
      },
      // Defter açıkken F8 / F9'u CustomerLedgerDrawer işler (seçili satırı o bilir).
      onReceipt: () => {
        if (!authSession || modal.kind !== "none" || drawerCustomerId) return;
        if (lastEntryRef.current) void requestReceipt(lastEntryRef.current);
        else showReceiptNotice(false, "Fiş için önce müşterinin defterine girin (Enter), sonra F8'e basın.");
      },
      onExcel: () => {
        if (!authSession || modal.kind !== "none" || drawerCustomerId) return;
        showReceiptNotice(false, "Excel için önce müşterinin defterine girin (Enter), sonra F9'a basın.");
      },
      onEscape: () => {
        if (modal.kind !== "none") {
          setModal({ kind: "none" });
        } else if (drawerCustomerId) {
          setDrawerCustomerId(null);
          focusSearchBox();
        } else if (searchQuery) {
          setSearchQuery("");
          setSelectedIndex(0);
          focusSearchBox();
        }
      },
    }),
    [authSession, sortedCustomers.length, drawerCustomerId, highlightedCustomer, modal.kind, searchQuery, focusSearchBox, requestReceipt, showReceiptNotice]
  );

  useKeyboardShortcuts(shortcutHandlers);

  const handleResumeDraft = (draft: DraftRecord) => {
    try {
      const parsed = JSON.parse(draft.payload_json);
      if (draft.form_type === "borc") {
        setModal({ kind: "debt", customerId: draft.customer_id, draft: parsed });
      } else if (draft.form_type === "tahsilat") {
        setModal({ kind: "collection", customerId: draft.customer_id, draft: parsed });
      } else {
        setModal({ kind: "customer", editing: null, draft: parsed });
      }
    } catch {
      setError("Taslak verisi okunamadı.");
    }
  };

  const handleDiscardDraft = async (draftKey: string) => {
    await api.discardDraft(draftKey);
    setDrafts((prev) => prev.filter((d) => d.draft_key !== draftKey));
  };

  const handleLockOrLogout = async (fullLogout: boolean) => {
    if (fullLogout) {
      await api.logout();
    }
    setAuthSession(null);
    setDrawerCustomerId(null);
    setModal({ kind: "none" });
  };

  const stampNowHHmm = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  const reloadAll = async (triggerCloudPush = false, bumpDrawerNonce = true) => {
    if (!sessionCtx) return;
    await refreshData(sessionCtx.shop_id, filter);
    if (bumpDrawerNonce) setLedgerRefreshNonce((n) => n + 1);
    if (triggerCloudPush) {
      setLastBackupTime(stampNowHHmm());
      if (syncStatus?.is_configured) {
        void api.syncNow(sessionCtx.shop_id).then((res) => setSyncStatus(res.status)).catch(() => {});
      }
    }
  };

  reloadAllRef.current = () => reloadAll(false, true);

  const handleSafeFlushAndBackup = async () => {
    try {
      await api.safeFlushAndBackup();
      setLastBackupTime(stampNowHHmm());
      showToast("Tüm borçlar ve kayıtlar diske işlendi ve güvenli yedek alındı ✓");
    } catch (err) {
      setError(`Güvenli yedekleme hatası: ${String(err)}`);
    }
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500 dark:bg-slate-950">
        VeresiyePro başlatılıyor...
      </div>
    );
  }

  if (!authSession || !activeUser || !sessionCtx) {
    return (
      <LoginScreen
        shopName={sessionCtx?.shop_name ?? "VeresiyePro"}
        users={sessionCtx?.users ?? []}
        onAuthenticated={async (sess) => {
          setAuthSession(sess);
          if (sessionCtx) {
            await refreshData(sessionCtx.shop_id, "aktif");
          }
        }}
      />
    );
  }

  const syncBadge = (() => {
    if (!syncStatus || syncStatus.status === "offline") {
      return {
        text: `Çevrimdışı · ${syncStatus?.pending_count ?? 0}`,
        cls: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200",
        icon: <CloudOff className="h-3.5 w-3.5" />,
      };
    }
    if (syncStatus.status === "error") {
      return {
        text: `Senk. Hatası (${syncStatus.pending_count})`,
        cls: "border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300",
        icon: <AlertTriangle className="h-3.5 w-3.5" />,
      };
    }
    return {
      text: "Senkronize",
      cls: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
      icon: <Cloud className="h-3.5 w-3.5" />,
    };
  })();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 font-black text-white">
              V
            </div>
            <div>
              <h1 className="text-base font-bold leading-tight">{sessionCtx.shop_name}</h1>
              <div className="text-xs text-slate-500">
                {activeUser.full_name} ·{" "}
                <span className="font-semibold">
                  {activeUser.role === "admin" ? "İşletme Sahibi" : "Kasiyer"}
                </span>{" "}
                · v{CURRENT_APP_VERSION}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setModal({ kind: "import_wizard" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              title="Eski programdan (.exa / Excel) veri aktar"
            >
              <FileUp className="h-3.5 w-3.5 text-indigo-600" />
              Veri Aktar (.exa)
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "backup_restore" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
              title="Uygulamanın kendi yedeğini indir veya geri yükle (.db)"
            >
              <DatabaseBackup className="h-3.5 w-3.5" />
              Yedekle / Yükle
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "mobile_access" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200"
              title="iPhone'dan borç / tahsilat girmek için telefonu bağla"
            >
              <Smartphone className="h-3.5 w-3.5" />
              Telefondan Bağlan
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "statistics" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200"
              title="Tüm zamanlar borç/tahsilat ve müşteri sıralamaları"
            >
              <PieChart className="h-3.5 w-3.5" />
              İstatistikler
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "reports" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <BarChart3 className="h-3.5 w-3.5 text-blue-600" />
              Raporlar
            </button>

            <button
              type="button"
              onClick={() => void handleSafeFlushAndBackup()}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
              title="Tüm değişiklikleri anında diske işle ve güvenlik yedeği al"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {lastBackupTime ? `Kaydedildi ${lastBackupTime}` : "Güvenli Kayıt"}
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "sync_settings" })}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${syncBadge.cls}`}
            >
              {syncBadge.icon}
              {syncBadge.text}
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "update_center" })}
              className={`relative inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                availableUpdate
                  ? "border-blue-500 bg-blue-600 text-white hover:bg-blue-700"
                  : "border-slate-200 bg-white hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              }`}
              title="Güncellemeleri kontrol et ve yenilikleri gör"
            >
              <DownloadCloud className="h-3.5 w-3.5" />
              {availableUpdate ? `Güncelle (v${availableUpdate.version})` : "Güncelleme"}
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "security" })}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                weakLogin
                  ? "border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200"
                  : "border-slate-200 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              }`}
              title={weakLogin ? "PIN veya şifre hâlâ ilk kurulumdaki gibi (1234 / admin123). Değiştirin." : "PIN ve şifreyi değiştir"}
            >
              <KeyRound className="h-3.5 w-3.5" /> {weakLogin ? "PIN'i Değiştirin!" : "PIN / Şifre"}
            </button>

            <button
              type="button"
              onClick={() => void handleLockOrLogout(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Lock className="h-3.5 w-3.5" /> Kilitle
            </button>

            <button
              type="button"
              onClick={() => void handleLockOrLogout(true)}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-rose-600 dark:border-slate-700 dark:hover:bg-slate-800"
              title="Oturumu Kapat"
            >
              <LogOut className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              title="Tema değiştir"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5">
        {/* Online Auto-Update Banner (opens UpdateModal with full release notes!) */}
        {availableUpdate && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-100">
            <div>
              <strong>Yeni Sürüm Hazır (v{availableUpdate.version})</strong> — Yenilikleri inceleyip
              verileriniz silinmeden tek tıkla güncelleyebilirsiniz.
            </div>
            <button
              type="button"
              onClick={() => setModal({ kind: "update_center" })}
              className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              Yenilikleri Gör &amp; Güncelle
            </button>
          </div>
        )}

        {toast && (
          <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
            {toast}
          </div>
        )}

        {error && (
          <div className="flex items-center justify-between rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-xs font-bold underline"
            >
              Kapat
            </button>
          </div>
        )}

        {drafts.length > 0 && (
          <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40">
            <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4" />
              Kaydedilmemiş İşlem Taslağı Kurtarıldı ({drafts.length})
            </div>
            <div className="space-y-2">
              {drafts.map((d) => (
                <div
                  key={d.draft_key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs shadow-sm dark:bg-slate-900"
                >
                  <div>
                    <span className="font-bold uppercase">{d.form_type}</span> · Son kayıt:{" "}
                    {formatDateTR(d.updated_at)}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleResumeDraft(d)}
                      className="rounded-md bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-700"
                    >
                      Kaldığın Yerden Devam Et
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDiscardDraft(d.draft_key)}
                      className="rounded-md border border-slate-300 px-2.5 py-1 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      Sil
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <DashboardCards summary={summary} onSelectFilter={setFilter} />

        <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-blue-600" />
              <input
                ref={searchInputRef}
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSelectedIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && sortedCustomers.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedIndex((i) => Math.min(i + 1, sortedCustomers.length - 1));
                  } else if (e.key === "ArrowUp" && sortedCustomers.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedIndex((i) => Math.max(i - 1, 0));
                  } else if (e.key === "Enter" && sortedCustomers[selectedIndex]) {
                    e.preventDefault();
                    e.stopPropagation();
                    openCustomerPage(sortedCustomers[selectedIndex].customer_id);
                  }
                }}
                placeholder="Direkt yazmaya başla (Ad, lakap, tel)... [↑↓ Listede Gez · Enter: Deftere Gir · Esc: Temizle]"
                className="w-full rounded-xl border-2 border-blue-500/70 bg-blue-50/30 py-2.5 pl-10 pr-4 text-sm font-medium focus:border-blue-600 focus:bg-white focus:outline-none dark:border-blue-500/60 dark:bg-slate-950"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  setModal({
                    kind: "debt",
                    customerId: drawerCustomerId ?? highlightedCustomer?.customer_id,
                  })
                }
                disabled={sortedCustomers.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <PlusCircle className="h-4 w-4" />
                Borç Ekle (F2/F5)
              </button>
              <button
                type="button"
                onClick={() =>
                  setModal({
                    kind: "collection",
                    customerId: drawerCustomerId ?? highlightedCustomer?.customer_id,
                  })
                }
                disabled={sortedCustomers.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <MinusCircle className="h-4 w-4" />
                Tahsilat Al (F3/F6)
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "customer", editing: null })}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
              >
                <UserPlus className="h-4 w-4" />
                Yeni Müşteri (F4)
              </button>
            </div>
          </div>

          {/* Filter Tabs + Sorting Rule Dropdown */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {FILTER_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setFilter(t.id);
                    setSelectedIndex(0);
                    focusSearchBox();
                  }}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                    filter === t.id
                      ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <ArrowUpDown className="h-3.5 w-3.5 text-slate-500" />
              <span className="font-semibold text-slate-500">Sırala:</span>
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as CustomerSortKey);
                  setSelectedIndex(0);
                  focusSearchBox();
                }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="last_tx_desc">Son İşleme Göre (En Yeni Üstte)</option>
                <option value="balance_desc">Borç Tutarı (En Çok → En Az)</option>
                <option value="balance_asc">Borç Tutarı (En Az → En Çok)</option>
                <option value="name_asc">İsme Göre (A → Z)</option>
                <option value="name_desc">İsme Göre (Z → A)</option>
              </select>
            </div>
          </div>

          <div className="max-h-[58vh] overflow-y-auto overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="sticky top-0 z-10 bg-white dark:bg-slate-900">
                <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-800">
                  <th className="py-2.5 pr-3">Müşteri / Lakap</th>
                  <th className="px-3 py-2.5">Telefon</th>
                  <th className="px-3 py-2.5 text-right">Bakiye</th>
                  <th className="px-3 py-2.5">Durum</th>
                  <th className="px-3 py-2.5">Son İşlem</th>
                  <th className="py-2.5 pl-3 text-right">Hızlı İşlem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {sortedCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                      Kayıt bulunamadı. <strong>F4</strong> ile ilk müşteriyi ekleyebilir veya{" "}
                      <strong>Veri Aktar (.exa)</strong> ile eski programdan aktarabilirsiniz.
                    </td>
                  </tr>
                ) : (
                  sortedCustomers.map((c, idx) => {
                    const isSelected = idx === selectedIndex;
                    return (
                      <tr
                        key={c.customer_id}
                        ref={(el) => {
                          customerRowRefs.current[idx] = el;
                        }}
                        onClick={() => {
                          setSelectedIndex(idx);
                          openCustomerPage(c.customer_id);
                        }}
                        className={`cursor-pointer transition ${
                          isSelected
                            ? "bg-blue-50 ring-1 ring-inset ring-blue-400 dark:bg-blue-950/50 dark:ring-blue-600"
                            : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                        }`}
                      >
                        <td className="py-3 pr-3">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {c.full_name}
                          </div>
                          {c.nickname && (
                            <div className="text-xs text-slate-500">{c.nickname}</div>
                          )}
                        </td>
                        <td className="px-3 py-3 tabular-nums text-slate-600 dark:text-slate-300">
                          {c.phone || "-"}
                        </td>
                        <td className="px-3 py-3 text-right">
                          <span
                            className={`text-base font-bold tabular-nums ${
                              c.balance_kurus > 0
                                ? "text-rose-600 dark:text-rose-400"
                                : c.balance_kurus < 0
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-slate-500"
                            }`}
                          >
                            {formatKurusToTL(c.balance_kurus)}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {c.status === "kara_liste" && (
                              <span className="rounded bg-red-600 px-2 py-0.5 text-xs font-bold text-white">
                                Kara Liste
                              </span>
                            )}
                            {c.is_over_limit && (
                              <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                                Limit Aşıldı
                              </span>
                            )}
                            {c.is_overdue && (
                              <span className="rounded bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800 dark:bg-rose-950 dark:text-rose-300">
                                Vadesi Geçti
                              </span>
                            )}
                            {c.status === "aktif" && !c.is_over_limit && !c.is_overdue && (
                              <span className="text-xs text-slate-400">Normal</span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-xs tabular-nums text-slate-500">
                          {formatDateTR(c.last_tx_at)}
                        </td>
                        <td className="py-3 pl-3 text-right">
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setModal({ kind: "debt", customerId: c.customer_id });
                              }}
                              className="rounded-lg bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300"
                            >
                              + Borç
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setModal({ kind: "collection", customerId: c.customer_id });
                              }}
                              className="rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                            >
                              - Tahsilat
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openCustomerPage(c.customer_id);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              <BookOpen className="h-3.5 w-3.5" /> Defter
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* Modals & Full-Screen Customer Ledger */}
      {modal.kind === "customer" && (
        <CustomerModal
          shopId={sessionCtx.shop_id}
          activeUser={activeUser}
          editingCustomer={modal.editing}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onSaved={async (saved) => {
            setModal({ kind: "none" });
            await reloadAll(true);
            showToast(`${saved.full_name} kaydedildi ve yedeklendi.`);
          }}
          onDeleted={async (deletedName) => {
            setModal({ kind: "none" });
            setDrawerCustomerId(null);
            await reloadAll(true);
            showToast(`${deletedName} kalıcı olarak silindi (güvenlik yedeği alındı).`);
          }}
        />
      )}

      {modal.kind === "debt" && (
        <DebtModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customers={sortedCustomers}
          preselectedCustomerId={modal.customerId}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onCommitted={async (entry) => {
            setModal({ kind: "none" });
            await reloadAll(true);
            lastEntryRef.current = entry;
            showToast("Borç kaydedildi ve anlık yedek alındı. Fiş yazdırmak için F8.");
          }}
        />
      )}

      {modal.kind === "collection" && (
        <CollectionModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customers={sortedCustomers}
          preselectedCustomerId={modal.customerId}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onCommitted={async (entry) => {
            setModal({ kind: "none" });
            await reloadAll(true);
            lastEntryRef.current = entry;
            showToast("Tahsilat kaydedildi ve anlık yedek alındı. Fiş yazdırmak için F8.");
          }}
        />
      )}

      {modal.kind === "sync_settings" && (
        <SyncSettingsModal
          shopId={sessionCtx.shop_id}
          shopName={sessionCtx.shop_name}
          activeUser={activeUser}
          syncStatus={syncStatus}
          summary={summary}
          customers={sortedCustomers}
          onClose={() => setModal({ kind: "none" })}
          onUpdated={() => void reloadAll(false)}
        />
      )}

      {modal.kind === "import_wizard" && (
        <ImportWizardModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          existingCustomers={sortedCustomers}
          onClose={() => setModal({ kind: "none" })}
          onImported={() => void reloadAll(true)}
        />
      )}

      {modal.kind === "backup_restore" && (
        <BackupRestoreModal
          activeUser={activeUser}
          onClose={() => setModal({ kind: "none" })}
          onRestored={() => {
            void reloadAll(false);
            showToast("Yedek başarıyla geri yüklendi.");
          }}
        />
      )}

      {modal.kind === "update_center" && (
        <UpdateModal
          availableUpdate={availableUpdate}
          onUpdateFound={setAvailableUpdate}
          onClose={() => setModal({ kind: "none" })}
        />
      )}

      {modal.kind === "statistics" && (
        <StatisticsModal
          shopName={sessionCtx.shop_name}
          summary={summary}
          customers={sortedCustomers}
          onOpenCustomer={(cid) => openCustomerPage(cid)}
          onClose={() => setModal({ kind: "none" })}
        />
      )}

      {modal.kind === "reports" && (
        <ReportsModal
          shopId={sessionCtx.shop_id}
          shopName={sessionCtx.shop_name}
          activeUser={activeUser}
          onClose={() => setModal({ kind: "none" })}
        />
      )}

      {modal.kind === "security" && authSession && (
        <SecurityModal
          userId={authSession.user.id}
          onClose={() => setModal({ kind: "none" })}
          onChanged={checkWeakLogin}
        />
      )}

      {modal.kind === "mobile_access" && (
        <MobileAccessModal onClose={() => setModal({ kind: "none" })} />
      )}

      {modal.kind === "receipt_printer" && (
        <ReceiptPrinterModal
          willPrint={modal.entry !== null}
          onSelect={(printer) => {
            const entry = modal.entry;
            setReceiptPrinter(printer);
            setModal({ kind: "none" });
            if (entry) void requestReceipt(entry);
            else showReceiptNotice(true, `Fiş yazıcısı seçildi: ${printer}`);
          }}
          onClose={() => setModal({ kind: "none" })}
        />
      )}

      {receiptNotice && (
        <div
          role="status"
          className={`fixed bottom-24 left-1/2 z-[60] max-w-xl -translate-x-1/2 rounded-xl px-5 py-3 text-sm font-bold text-white shadow-2xl ${
            receiptNotice.ok ? "bg-emerald-700" : "bg-red-700"
          }`}
        >
          {receiptNotice.text}
        </div>
      )}

      {drawerCustomer && (
        <CustomerLedgerDrawer
          shopId={sessionCtx.shop_id}
          shopName={sessionCtx.shop_name}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customer={drawerCustomer}
          refreshNonce={ledgerRefreshNonce}
          modalOpen={modal.kind !== "none"}
          onClose={() => {
            setDrawerCustomerId(null);
            focusSearchBox();
          }}
          onEditCustomer={(cust) => setModal({ kind: "customer", editing: cust })}
          onQuickDebt={(cid) => setModal({ kind: "debt", customerId: cid })}
          onQuickCollection={(cid) => setModal({ kind: "collection", customerId: cid })}
          onPrintReceipt={(entry) => void requestReceipt(entry)}
          onChooseReceiptPrinter={() => setModal({ kind: "receipt_printer", entry: null })}
          onLedgerChanged={(reloadDrawer = true) => void reloadAll(true, reloadDrawer)}
        />
      )}
    </div>
  );
}

export default App;
