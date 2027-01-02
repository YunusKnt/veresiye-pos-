import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowUpDown,
  BarChart3,
  BookOpen,
  CheckCircle2,
  DatabaseBackup,
  DownloadCloud,
  ExternalLink,
  FileUp,
  FolderOpen,
  FolderSync,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  MessageCircle,
  MinusCircle,
  Moon,
  PieChart,
  PlusCircle,
  Search,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  UserPlus,
  X,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./lib/api";
import { formatDateTR, formatKurusToTL } from "./lib/format";
import { checkForAppUpdate, type AvailableUpdateInfo } from "./lib/updater";
import { getReceiptPrinter, printEntryReceipt, setReceiptPrinter } from "./lib/receipt";
import type { ReportDocumentPayload } from "./lib/printer";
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
import { SecurityModal, type AppLayoutMode } from "./components/SecurityModal";
import { StatisticsModal } from "./components/StatisticsModal";
import { ReportPreviewModal } from "./components/ReportPreviewModal";
import { OverdueRemindersModal } from "./components/OverdueRemindersModal";
import type {
  AppNotifyFn,
  AuthSessionView,
  CustomerBalance,
  CustomerFilter,
  DashboardSummary,
  DraftRecord,
  LedgerEntryRecord,
  SessionContext,
  ShopSettings,
  SyncStatusInfo,
} from "./types/domain";

type ActiveModal =
  | { kind: "none" }
  | { kind: "debt"; customerId?: string | null; draft?: DebtDraftPayload | null }
  | { kind: "collection"; customerId?: string | null; draft?: CollectionDraftPayload | null }
  | { kind: "customer"; editing: CustomerBalance | null; draft?: CustomerDraftPayload | null }
  | { kind: "sync_settings" }
  | { kind: "import_wizard" }
  | { kind: "backup_restore"; initialTab?: "backup" | "archive" }
  | { kind: "update_center" }
  | { kind: "reports" }
  | { kind: "statistics" }
  | { kind: "overdue_reminders" }
  | { kind: "mobile_access" }
  | { kind: "security"; initialTab?: "security" | "shop" }
  | { kind: "receipt_printer"; entry: LedgerEntryRecord | null };

type CustomerSortKey =
  | "last_tx_desc"
  | "balance_desc"
  | "balance_asc"
  | "name_asc"
  | "name_desc";

interface SmartToast {
  id: number;
  message: string;
  type: "success" | "error" | "info";
  filePath?: string;
}

interface PreviewState {
  doc: ReportDocumentPayload;
  onExportExcel?: () => Promise<string | void>;
}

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
  const [layoutMode, setLayoutMode] = useState<AppLayoutMode>(() => {
    return window.localStorage.getItem("veresiye_layout_mode") === "topbar" ? "topbar" : "sidebar";
  });
  const handleLayoutModeChange = useCallback((mode: AppLayoutMode) => {
    setLayoutMode(mode);
    window.localStorage.setItem("veresiye_layout_mode", mode);
  }, []);
  const [sessionCtx, setSessionCtx] = useState<SessionContext | null>(null);
  const [shopSettings, setShopSettings] = useState<ShopSettings | null>(null);
  const [authSession, setAuthSession] = useState<AuthSessionView | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [syncStatus, setSyncStatus] = useState<SyncStatusInfo | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  // Master list of ALL customers (prevents filter leaks in modals, stats, and open customer drawer!)
  const [allCustomers, setAllCustomers] = useState<CustomerBalance[]>([]);
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);

  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<CustomerFilter>("aktif");
  const [sortBy, setSortBy] = useState<CustomerSortKey>("last_tx_desc");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [modal, setModal] = useState<ActiveModal>({ kind: "none" });
  const [previewState, setPreviewState] = useState<PreviewState | null>(null);
  const [drawerCustomerId, setDrawerCustomerId] = useState<string | null>(null);
  const [ledgerRefreshNonce, setLedgerRefreshNonce] = useState(0);

  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdateInfo | null>(null);
  const [lastBackupTime, setLastBackupTime] = useState<string | null>(null);
  const [toast, setToast] = useState<SmartToast | null>(null);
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

  const notify: AppNotifyFn = useCallback((message, type = "success", filePath) => {
    const id = Date.now();
    setToast({ id, message, type, filePath });
    window.setTimeout(
      () => setToast((cur) => (cur?.id === id ? null : cur)),
      filePath ? 9000 : 4000
    );
  }, []);

  // Fiş sonucu müşteri defterinin üstünde de görünsün diye ayrı sabit bildirim
  const [receiptNotice, setReceiptNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const receiptNoticeTimer = useRef<number | undefined>(undefined);
  const receiptBusyRef = useRef(false);
  const lastEntryRef = useRef<LedgerEntryRecord | null>(null);

  const showReceiptNotice = useCallback((ok: boolean, text: string) => {
    window.clearTimeout(receiptNoticeTimer.current);
    setReceiptNotice({ ok, text });
    receiptNoticeTimer.current = window.setTimeout(
      () => setReceiptNotice(null),
      ok ? 4000 : 8000
    );
  }, []);

  const displayShopName = shopSettings?.shop_name || sessionCtx?.shop_name || "VeresiyePro";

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
        showReceiptNotice(
          true,
          await printEntryReceipt(displayShopName, entry, printer, shopSettings?.receipt_footer)
        );
      } catch (err) {
        showReceiptNotice(false, `Fiş yazdırılamadı: ${String(err)}`);
      } finally {
        receiptBusyRef.current = false;
      }
    },
    [displayShopName, shopSettings?.receipt_footer, showReceiptNotice]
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

  const formatBackupHHmm = (iso: string | null | undefined): string | null => {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  const refreshData = useCallback(async (shopId: string) => {
    const [ctx, st, s, list, d, sh, bs] = await Promise.all([
      api.getSessionContext().catch(() => null),
      api.getSyncStatus(shopId),
      api.getDashboardSummary(shopId),
      api.listCustomersWithBalances(shopId, "", "tumu"),
      api.listRecoverableDrafts(),
      api.getShopSettings(shopId).catch(() => null),
      api.getBackupSettings().catch(() => null),
    ]);
    if (ctx) setSessionCtx(ctx);
    setSyncStatus(st);
    setSummary(s);
    setAllCustomers(list);
    setDrafts(d);
    if (sh) setShopSettings(sh);
    const syncedTime = formatBackupHHmm(bs?.last_tx_backup_at);
    if (syncedTime) {
      setLastBackupTime((prev) => prev ?? syncedTime);
    }
  }, []);

  // All non-archived customers for modals, statistics, and WhatsApp summary
  const allActiveCustomers = useMemo(
    () => allCustomers.filter((c) => c.status !== "arsiv"),
    [allCustomers]
  );

  // Live counts per filter tab
  const filterCounts = useMemo(() => {
    const counts: Record<CustomerFilter, number> = {
      aktif: 0,
      borclular: 0,
      limit_asan: 0,
      vadesi_gecen: 0,
      kara_liste: 0,
      arsiv: 0,
      tumu: allCustomers.length,
    };
    for (const c of allCustomers) {
      if (c.status === "arsiv") {
        counts.arsiv++;
      } else {
        counts.aktif++;
        if (c.balance_kurus > 0) counts.borclular++;
        if (c.is_over_limit) counts.limit_asan++;
        if (c.is_overdue) counts.vadesi_gecen++;
        if (c.status === "kara_liste") counts.kara_liste++;
      }
    }
    return counts;
  }, [allCustomers]);

  // Instant 0ms client-side filter + search + sort
  const sortedCustomers = useMemo(() => {
    const filteredByTab = allCustomers.filter((c) => {
      switch (filter) {
        case "tumu":
          return true;
        case "borclular":
          return c.status !== "arsiv" && c.balance_kurus > 0;
        case "limit_asan":
          return c.status !== "arsiv" && c.is_over_limit;
        case "vadesi_gecen":
          return c.status !== "arsiv" && c.is_overdue;
        case "kara_liste":
          return c.status === "kara_liste";
        case "arsiv":
          return c.status === "arsiv";
        default:
          return c.status !== "arsiv";
      }
    });

    const q = normalizeTr(searchQuery.trim());
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const arr =
      tokens.length === 0
        ? [...filteredByTab]
        : filteredByTab.filter((c) => {
            const hay = normalizeTr(
              `${c.full_name} ${c.nickname} ${c.phone} ${c.address} ${c.note}`
            );
            return tokens.every((tok) => hay.includes(tok));
          });

    const maxValidIso = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const normTxDate = (iso: string | null) => {
      if (!iso) return "";
      return iso > maxValidIso ? `0000-future-${iso}` : iso;
    };

    arr.sort((a, b) => {
      switch (sortBy) {
        case "last_tx_desc": {
          const ta = normTxDate(a.last_tx_at);
          const tb = normTxDate(b.last_tx_at);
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
  }, [allCustomers, filter, searchQuery, sortBy]);

  useEffect(() => {
    Promise.all([api.getSessionContext(), api.restoreCachedSession()])
      .then(async ([ctx, cached]) => {
        setSessionCtx(ctx);
        setAuthSession(cached);
        if (cached) {
          await refreshData(ctx.shop_id);
        }
      })
      .catch((err) => setError(String(err)))
      .finally(() => setAuthChecked(true));

    void checkForAppUpdate().then((upd) => {
      if (upd) setAvailableUpdate(upd);
    });
  }, [refreshData]);

  const activeShopId = sessionCtx?.shop_id ?? null;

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

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (sortedCustomers.length === 0) return 0;
      return Math.min(prev, sortedCustomers.length - 1);
    });
  }, [sortedCustomers.length]);

  useEffect(() => {
    lastEntryRef.current = null;
  }, [searchQuery, selectedIndex, drawerCustomerId, filter, sortBy]);

  useEffect(() => {
    if (!drawerCustomerId && modal.kind === "none" && !previewState) {
      customerRowRefs.current[selectedIndex]?.scrollIntoView({
        block: "nearest",
        behavior: "auto",
      });
    }
  }, [selectedIndex, drawerCustomerId, modal.kind, previewState]);

  useEffect(() => {
    if (authSession && modal.kind === "none" && !drawerCustomerId && !previewState) {
      focusSearchBox();
    }
  }, [authSession, modal.kind, drawerCustomerId, previewState, focusSearchBox]);

  useEffect(() => {
    if (!authSession || modal.kind !== "none" || drawerCustomerId || previewState) return;

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const activeEl = document.activeElement;
      const isSearchFocused = activeEl === searchInputRef.current;
      const tag = activeEl?.tagName ?? "";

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
      if (
        e.key === "Enter" &&
        sortedCustomers[selectedIndex] &&
        (isSearchFocused || tag !== "BUTTON")
      ) {
        if (tag !== "SELECT" && tag !== "TEXTAREA") {
          e.preventDefault();
          openCustomerPage(sortedCustomers[selectedIndex].customer_id);
          return;
        }
      }

      if (!isSearchFocused && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
        if (e.key.length === 1) {
          searchInputRef.current?.focus();
        }
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [
    authSession,
    modal.kind,
    drawerCustomerId,
    previewState,
    sortedCustomers,
    selectedIndex,
    openCustomerPage,
  ]);

  const activeUser = authSession?.user ?? null;

  // Lookup in ALL customers so completing a payment on 'Borçlular' tab NEVER closes the drawer!
  const drawerCustomer = useMemo(
    () => allCustomers.find((c) => c.customer_id === drawerCustomerId) ?? null,
    [allCustomers, drawerCustomerId]
  );

  const highlightedCustomer = sortedCustomers[selectedIndex] ?? sortedCustomers[0] ?? null;

  const shortcutHandlers = useMemo(
    () => ({
      onFocusSearch: () => {
        if (!authSession || previewState) return;
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      },
      onQuickDebt: () => {
        if (!authSession || previewState) return;
        if (allActiveCustomers.length === 0) {
          setModal({ kind: "customer", editing: null });
          return;
        }
        setModal({
          kind: "debt",
          customerId: drawerCustomerId ?? highlightedCustomer?.customer_id,
        });
      },
      onQuickCollection: () => {
        if (!authSession || previewState || allActiveCustomers.length === 0) return;
        setModal({
          kind: "collection",
          customerId: drawerCustomerId ?? highlightedCustomer?.customer_id,
        });
      },
      onNewCustomer: () => {
        if (!authSession || previewState) return;
        setModal({ kind: "customer", editing: null });
      },
      onReceipt: () => {
        if (!authSession || modal.kind !== "none" || drawerCustomerId || previewState) return;
        if (lastEntryRef.current) void requestReceipt(lastEntryRef.current);
        else
          showReceiptNotice(
            false,
            "Fiş için önce müşterinin defterine girin (Enter), sonra F8'e basın."
          );
      },
      onExcel: () => {
        if (!authSession || modal.kind !== "none" || drawerCustomerId || previewState) return;
        showReceiptNotice(
          false,
          "Excel için önce müşterinin defterine girin (Enter), sonra F9'a basın."
        );
      },
      onEscape: () => {
        if (previewState) {
          setPreviewState(null);
        } else if (modal.kind !== "none") {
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
    [
      authSession,
      previewState,
      allActiveCustomers.length,
      drawerCustomerId,
      highlightedCustomer,
      modal.kind,
      searchQuery,
      focusSearchBox,
      requestReceipt,
      showReceiptNotice,
    ]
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
    } else {
      await api.setDesktopLockState(false).catch(() => {});
    }
    setAuthSession(null);
    setDrawerCustomerId(null);
    setPreviewState(null);
    setModal({ kind: "none" });
  };

  const stampNowHHmm = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  const reloadAll = async (triggerCloudPush = false, bumpDrawerNonce = true) => {
    if (!sessionCtx) return;
    await refreshData(sessionCtx.shop_id);
    if (bumpDrawerNonce) setLedgerRefreshNonce((n) => n + 1);
    if (triggerCloudPush) {
      setLastBackupTime(stampNowHHmm());
      if (syncStatus?.is_configured) {
        void api
          .syncNow(sessionCtx.shop_id)
          .then((res) => setSyncStatus(res.status))
          .catch(() => {});
      }
    }
  };

  reloadAllRef.current = () => reloadAll(true, true);

  const handleSafeFlushAndBackup = async () => {
    try {
      await api.safeFlushAndBackup();
      setLastBackupTime(stampNowHHmm());
      notify("Tüm borçlar ve kayıtlar diske işlendi ve güvenli yedek alındı.", "success");
    } catch (err) {
      setError(`Güvenli yedekleme hatası: ${String(err)}`);
    }
  };

  const openPreview = useCallback(
    (doc: ReportDocumentPayload, onExportExcel?: () => Promise<string | void>) => {
      setPreviewState({ doc, onExportExcel });
    },
    []
  );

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
        shopName={displayShopName}
        users={sessionCtx?.users ?? []}
        onAuthenticated={async (sess) => {
          setAuthSession(sess);
          if (sessionCtx) {
            await refreshData(sessionCtx.shop_id);
          }
        }}
      />
    );
  }

  const syncDot = !syncStatus?.is_configured
    ? null
    : syncStatus.status === "synced"
    ? "bg-emerald-500"
    : syncStatus.status === "error"
    ? "bg-rose-500"
    : "bg-amber-500";

  return (
    <div
      className={`flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 ${
        layoutMode === "topbar" ? "flex-col" : "flex-row"
      }`}
    >
      {layoutMode === "topbar" ? (
        /* Classic Top Navigation Bar (v1.8.5 habit, upgraded with all v1.9.0 tools) */
        <header className="z-30 shrink-0 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 font-black text-white">
                V
              </div>
              <div>
                <h1 className="text-sm font-black leading-tight">{displayShopName}</h1>
                <div className="text-[11px] text-slate-500">
                  {activeUser.full_name} ·{" "}
                  <span className="font-semibold">
                    {activeUser.role === "admin" ? "Sahip" : "Kasiyer"}
                  </span>{" "}
                  · v{CURRENT_APP_VERSION}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setModal({ kind: "reports" })}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200"
              >
                <BarChart3 className="h-3.5 w-3.5" /> Raporlar
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "statistics" })}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200"
              >
                <PieChart className="h-3.5 w-3.5" /> İstatistikler
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "backup_restore", initialTab: "archive" })}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <Archive className="h-3.5 w-3.5 text-sky-600" /> Arşiv
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "backup_restore", initialTab: "backup" })}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
              >
                <DatabaseBackup className="h-3.5 w-3.5" /> Yedekle / Drive
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "mobile_access" })}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200"
              >
                <Smartphone className="h-3.5 w-3.5" /> Telefon
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "import_wizard" })}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <FileUp className="h-3.5 w-3.5 text-violet-600" /> Veri Aktar
              </button>
              <button
                type="button"
                onClick={() => void handleSafeFlushAndBackup()}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {lastBackupTime ? `Kaydedildi ${lastBackupTime}` : "Güvenli Kayıt"}
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "sync_settings" })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
              >
                <FolderSync className="h-3.5 w-3.5 text-emerald-600" />
                Yedek &amp; Ekip
                {syncDot && <span className={`h-2 w-2 rounded-full ${syncDot}`} />}
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "update_center" })}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                  availableUpdate
                    ? "border-blue-500 bg-blue-600 text-white hover:bg-blue-700"
                    : "border-slate-200 bg-white hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
                }`}
              >
                <DownloadCloud className="h-3.5 w-3.5" />
                {availableUpdate ? `v${availableUpdate.version}` : "Güncelleme"}
              </button>
              <button
                type="button"
                onClick={() => setModal({ kind: "security", initialTab: weakLogin ? "security" : "shop" })}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                  weakLogin
                    ? "border-amber-400 bg-amber-100 text-amber-900"
                    : "border-slate-200 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                }`}
              >
                {weakLogin ? <KeyRound className="h-3.5 w-3.5" /> : <Settings className="h-3.5 w-3.5" />}
                {weakLogin ? "PIN!" : "Ayarlar"}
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
                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:text-rose-600 dark:border-slate-700"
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
                {darkMode ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </header>
      ) : (
        /* NakliyePro-Style Clean Left Navigation Sidebar */
        <aside className="flex w-56 shrink-0 flex-col justify-between border-r border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {/* Brand Card */}
            <div className="border-b border-slate-100 px-4 py-3.5 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 font-black text-white shadow-md shadow-blue-600/20">
                  V
                </div>
                <div className="min-w-0">
                  <h1 className="truncate text-sm font-black leading-tight text-slate-900 dark:text-white" title={displayShopName}>
                    {displayShopName}
                  </h1>
                  <div className="mt-0.5 truncate text-[11px] text-slate-500">
                    {activeUser.full_name} ·{" "}
                    <span className="font-semibold">
                      {activeUser.role === "admin" ? "Sahip" : "Kasiyer"}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Navigation Items */}
            <nav className="space-y-0.5 px-2.5 py-2.5">
              <button
                type="button"
                onClick={() => {
                  setModal({ kind: "none" });
                  focusSearchBox();
                }}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  modal.kind === "none"
                    ? "bg-blue-600 text-white shadow-sm shadow-blue-600/20"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <LayoutDashboard className="h-4 w-4 shrink-0" />
                <span>Kasa &amp; Defter</span>
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "reports" })}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  modal.kind === "reports"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <BarChart3 className="h-4 w-4 shrink-0 text-blue-500" />
                <span>Raporlar (PDF/Excel)</span>
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "statistics" })}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  modal.kind === "statistics"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <PieChart className="h-4 w-4 shrink-0 text-indigo-500" />
                <span>İstatistikler</span>
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "backup_restore", initialTab: "archive" })}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  modal.kind === "backup_restore" && modal.initialTab === "archive"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <Archive className="h-4 w-4 shrink-0 text-sky-500" />
                <span>Rapor Arşivi</span>
              </button>

              <div className="my-1.5 border-t border-slate-100 dark:border-slate-800" />

              <button
                type="button"
                onClick={() => setModal({ kind: "backup_restore", initialTab: "backup" })}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  modal.kind === "backup_restore" && modal.initialTab !== "archive"
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <DatabaseBackup className="h-4 w-4 shrink-0 text-emerald-500" />
                <span>Yedekle &amp; Drive</span>
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "mobile_access" })}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  modal.kind === "mobile_access"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <Smartphone className="h-4 w-4 shrink-0 text-blue-500" />
                <span>Telefondan Bağlan</span>
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "import_wizard" })}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  modal.kind === "import_wizard"
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <FileUp className="h-4 w-4 shrink-0 text-violet-500" />
                <span>Veri Aktar (.exa)</span>
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "sync_settings" })}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <span className="flex items-center gap-2.5">
                  <FolderSync className="h-4 w-4 shrink-0 text-emerald-500" />
                  <span>Otomatik Yedek &amp; Ekip</span>
                </span>
                {syncDot && <span className={`h-2 w-2 rounded-full ${syncDot}`} />}
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "security", initialTab: weakLogin ? "security" : "shop" })}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-bold transition ${
                  weakLogin
                    ? "bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-200"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {weakLogin ? (
                    <KeyRound className="h-4 w-4 shrink-0 text-amber-600" />
                  ) : (
                    <Settings className="h-4 w-4 shrink-0 text-slate-500" />
                  )}
                  <span>{weakLogin ? "PIN'i Değiştirin!" : "Ayarlar & PIN"}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => setModal({ kind: "update_center" })}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-bold transition ${
                  availableUpdate
                    ? "bg-blue-600 text-white hover:bg-blue-700"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <DownloadCloud className="h-4 w-4 shrink-0" />
                  <span>Güncellemeler</span>
                </span>
                {availableUpdate && (
                  <span className="rounded-full bg-emerald-400 px-1.5 py-0.5 text-[10px] font-black text-slate-950">
                    YENİ
                  </span>
                )}
              </button>
            </nav>
          </div>

          {/* Sidebar Footer Controls */}
          <div className="shrink-0 space-y-1.5 border-t border-slate-100 p-2.5 dark:border-slate-800">
            <button
              type="button"
              onClick={() => void handleSafeFlushAndBackup()}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-xs font-bold text-emerald-800 transition hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
              title="Tüm değişiklikleri anında diske işle ve güvenlik yedeği al"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {lastBackupTime ? `Kaydedildi ${lastBackupTime}` : "Güvenli Kayıt Al"}
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleLockOrLogout(false)}
                className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-200 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <Lock className="h-3.5 w-3.5" /> Kilitle
              </button>
              <button
                type="button"
                onClick={() => void handleLockOrLogout(true)}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-rose-600 dark:border-slate-700 dark:hover:bg-slate-800"
                title="Oturumu Kapat"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                title="Tema değiştir"
              >
                {darkMode ? <Sun className="h-3.5 w-3.5 text-amber-400" /> : <Moon className="h-3.5 w-3.5" />}
              </button>
            </div>
            <div className="text-center font-mono text-[10px] text-slate-400">
              VeresiyePro v{CURRENT_APP_VERSION}
            </div>
          </div>
        </aside>
      )}

      {/* Main Workspace */}
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-7xl space-y-4 px-5 py-5">
          {availableUpdate && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-300 bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-3 text-sm text-white shadow-md">
              <div>
                <strong>Yeni Sürüm Hazır (v{availableUpdate.version})</strong> — Yenilikleri inceleyip
                verileriniz silinmeden tek tıkla güncelleyebilirsiniz.
              </div>
              <button
                type="button"
                onClick={() => setModal({ kind: "update_center" })}
                className="rounded-lg bg-white px-4 py-1.5 text-xs font-extrabold text-blue-700 hover:bg-slate-100"
              >
                Yenilikleri Gör &amp; Güncelle
              </button>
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

          <DashboardCards
            summary={summary}
            onSelectFilter={setFilter}
            onOpenOverdueReminders={() => setModal({ kind: "overdue_reminders" })}
          />

          {/* Customer Search, Quick Counter Actions & Table */}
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
                  placeholder="Direkt yazmaya başla (Ad, lakap, tel)... [↑↓ Gez · Enter: Deftere Gir · Esc: Temizle]"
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
                  disabled={allActiveCustomers.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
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
                  disabled={allActiveCustomers.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50"
                >
                  <MinusCircle className="h-4 w-4" />
                  Tahsilat Al (F3/F6)
                </button>
                <button
                  type="button"
                  onClick={() => setModal({ kind: "customer", editing: null })}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700"
                >
                  <UserPlus className="h-4 w-4" />
                  Yeni Müşteri (F4)
                </button>
              </div>
            </div>

            {/* Filter Tabs with Live Counts + Sorting */}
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
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold transition ${
                      filter === t.id
                        ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    <span>{t.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold tabular-nums ${
                        filter === t.id
                          ? "bg-white/20 text-white dark:bg-slate-900/20 dark:text-slate-900"
                          : "bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {filterCounts[t.id]}
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {filter === "vadesi_gecen" && filterCounts.vadesi_gecen > 0 && (
                  <button
                    type="button"
                    onClick={() => setModal({ kind: "overdue_reminders" })}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-700"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    Vadesi Geçenlere Hatırlat (WA)
                  </button>
                )}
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

            <div className="max-h-[60vh] overflow-x-auto overflow-y-auto">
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
                        Kayıt bulunamadı. <strong>F4</strong> ile yeni müşteri ekleyebilir veya sol
                        menüden <strong>Veri Aktar (.exa)</strong> kullanabilirsiniz.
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
        </div>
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
            notify(`${saved.full_name} kaydedildi ve yedeklendi.`, "success");
          }}
          onDeleted={async (deletedName) => {
            setModal({ kind: "none" });
            setDrawerCustomerId(null);
            await reloadAll(true);
            notify(`${deletedName} kalıcı olarak silindi (güvenlik yedeği alındı).`, "info");
          }}
        />
      )}

      {modal.kind === "debt" && (
        <DebtModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customers={allActiveCustomers}
          preselectedCustomerId={modal.customerId}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onCommitted={async (entry) => {
            setModal({ kind: "none" });
            await reloadAll(true);
            lastEntryRef.current = entry;
            notify("Borç kaydedildi ve anlık yedek alındı. Fiş yazdırmak için F8.", "success");
          }}
        />
      )}

      {modal.kind === "collection" && (
        <CollectionModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customers={allActiveCustomers}
          preselectedCustomerId={modal.customerId}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onCommitted={async (entry) => {
            setModal({ kind: "none" });
            await reloadAll(true);
            lastEntryRef.current = entry;
            notify("Tahsilat kaydedildi ve anlık yedek alındı. Fiş yazdırmak için F8.", "success");
          }}
        />
      )}

      {modal.kind === "sync_settings" && (
        <SyncSettingsModal
          shopId={sessionCtx.shop_id}
          shopName={displayShopName}
          activeUser={activeUser}
          syncStatus={syncStatus}
          summary={summary}
          customers={allActiveCustomers}
          onClose={() => setModal({ kind: "none" })}
          onUpdated={() => void reloadAll(false)}
        />
      )}

      {modal.kind === "import_wizard" && (
        <ImportWizardModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          existingCustomers={allCustomers}
          onClose={() => setModal({ kind: "none" })}
          onImported={() => void reloadAll(true)}
        />
      )}

      {modal.kind === "backup_restore" && (
        <BackupRestoreModal
          activeUser={activeUser}
          initialTab={modal.initialTab ?? "backup"}
          onNotify={notify}
          onClose={() => setModal({ kind: "none" })}
          onRestored={() => {
            void reloadAll(false);
            notify("Yedek başarıyla doğrulandı ve geri yüklendi.", "success");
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
          shopId={sessionCtx.shop_id}
          shopName={displayShopName}
          shopSettings={shopSettings}
          summary={summary}
          customers={allActiveCustomers}
          onOpenCustomer={(cid) => openCustomerPage(cid)}
          onPreviewReport={openPreview}
          onNotify={notify}
          onClose={() => setModal({ kind: "none" })}
        />
      )}

      {modal.kind === "overdue_reminders" && (
        <OverdueRemindersModal
          shopName={displayShopName}
          customers={allActiveCustomers}
          onEditCustomer={(c) => setModal({ kind: "customer", editing: c })}
          onNotify={notify}
          onClose={() => setModal({ kind: "none" })}
        />
      )}

      {modal.kind === "reports" && (
        <ReportsModal
          shopId={sessionCtx.shop_id}
          shopName={displayShopName}
          shopSettings={shopSettings}
          activeUser={activeUser}
          onOpenCustomer={(cid) => openCustomerPage(cid)}
          onPreviewReport={openPreview}
          onNotify={notify}
          onClose={() => setModal({ kind: "none" })}
        />
      )}

      {modal.kind === "security" && authSession && (
        <SecurityModal
          shopId={sessionCtx.shop_id}
          activeUser={activeUser}
          shopSettings={shopSettings}
          layoutMode={layoutMode}
          onLayoutModeChange={handleLayoutModeChange}
          initialTab={modal.initialTab ?? "security"}
          onClose={() => setModal({ kind: "none" })}
          onChanged={checkWeakLogin}
          onShopSettingsSaved={(saved) => {
            setShopSettings(saved);
            setSessionCtx((cur) => (cur ? { ...cur, shop_name: saved.shop_name } : cur));
            notify("İşletme ve fiş bilgileri güncellendi.", "success");
          }}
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

      {drawerCustomer && (
        <CustomerLedgerDrawer
          shopId={sessionCtx.shop_id}
          shopName={displayShopName}
          shopSettings={shopSettings}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customer={drawerCustomer}
          refreshNonce={ledgerRefreshNonce}
          modalOpen={modal.kind !== "none" || previewState !== null}
          onClose={() => {
            setDrawerCustomerId(null);
            focusSearchBox();
          }}
          onEditCustomer={(cust) => setModal({ kind: "customer", editing: cust })}
          onQuickDebt={(cid) => setModal({ kind: "debt", customerId: cid })}
          onQuickCollection={(cid) => setModal({ kind: "collection", customerId: cid })}
          onPrintReceipt={(entry) => void requestReceipt(entry)}
          onChooseReceiptPrinter={() => setModal({ kind: "receipt_printer", entry: null })}
          onPreviewReport={openPreview}
          onNotify={notify}
          onLedgerChanged={(reloadDrawer = true) => void reloadAll(true, reloadDrawer)}
        />
      )}

      {/* Instant In-App Report & Statement Preview Modal */}
      {previewState && (
        <ReportPreviewModal
          document={previewState.doc}
          onExportExcel={previewState.onExportExcel}
          onNotify={notify}
          onClose={() => setPreviewState(null)}
        />
      )}

      {/* Receipt Status Toast */}
      {receiptNotice && (
        <div
          role="status"
          className={`fixed bottom-24 left-1/2 z-[80] max-w-xl -translate-x-1/2 rounded-xl px-5 py-3 text-sm font-bold text-white shadow-2xl ${
            receiptNotice.ok ? "bg-emerald-700" : "bg-red-700"
          }`}
        >
          {receiptNotice.text}
        </div>
      )}

      {/* NakliyePro-Style Smart Toast with Instant "Dosyayı Aç" & "Klasörde Göster" Actions */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-[90] flex max-w-md items-start gap-3 rounded-2xl border border-slate-700 bg-slate-900 p-4 text-white shadow-2xl dark:bg-slate-800">
          {toast.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
          ) : toast.type === "error" ? (
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-sky-400" />
          )}
          <div className="min-w-0 flex-1">
            <div className="text-xs font-bold leading-snug">{toast.message}</div>
            {toast.filePath && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {!toast.filePath.endsWith(".db") && (
                  <button
                    type="button"
                    onClick={() => void api.openFilePath(toast.filePath!)}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold hover:bg-blue-500"
                  >
                    <ExternalLink className="h-3 w-3" /> Dosyayı Aç
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void api.showInFolder(toast.filePath!)}
                  className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-semibold hover:bg-white/20"
                >
                  <FolderOpen className="h-3 w-3" /> Klasörde Göster
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
