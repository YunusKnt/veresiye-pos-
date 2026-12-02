import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  DownloadCloud,
  BarChart3,
  BookOpen,
  Cloud,
  CloudOff,
  DatabaseBackup,
  FileUp,
  Lock,
  LogOut,
  MessageCircle,
  MinusCircle,
  Moon,
  PlusCircle,
  Search,
  Sun,
  UserPlus,
  Users,
} from "lucide-react";
import { api } from "./lib/api";
import { formatDateTR, formatKurusToTL } from "./lib/format";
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
import { RestoreModal } from "./components/RestoreModal";
import { DebtorListModal } from "./components/DebtorListModal";
import { UpdateBanner } from "./components/UpdateBanner";
import { WhatsAppSummaryModal } from "./components/WhatsAppSummaryModal";
import { UpdateModal, CURRENT_APP_VERSION } from "./components/UpdateModal";
import { checkForAppUpdate, type AvailableUpdateInfo } from "./lib/updater";
import type {
  AuthSessionView,
  BackupStatus,
  CustomerBalance,
  CustomerFilter,
  DashboardSummary,
  DraftRecord,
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
  | { kind: "reports" }
  | { kind: "restore" }
  | { kind: "debtors" }
  | { kind: "wa_summary" }
  | { kind: "update_center" };

type CustomerSortKey = "last_tx_desc" | "balance_desc" | "balance_asc" | "name_asc" | "name_desc";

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

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return window.localStorage.getItem("veresiye_theme") === "dark";
  });
  const [sessionCtx, setSessionCtx] = useState<SessionContext | null>(null);
  const [authSession, setAuthSession] = useState<AuthSessionView | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [syncStatus, setSyncStatus] = useState<SyncStatusInfo | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [customers, setCustomers] = useState<CustomerBalance[]>([]);
  // Full active list for the customer pickers (independent of the search box / filter tabs).
  const [pickerCustomers, setPickerCustomers] = useState<CustomerBalance[]>([]);
  const [backupStatus, setBackupStatus] = useState<BackupStatus | null>(null);
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);

  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<CustomerFilter>("aktif");
  const [modal, setModal] = useState<ActiveModal>({ kind: "none" });
  const [drawerCustomerId, setDrawerCustomerId] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [sortBy, setSortBy] = useState<CustomerSortKey>(() => {
    try {
      return (window.localStorage.getItem("veresiye_sort") as CustomerSortKey) || "last_tx_desc";
    } catch {
      return "last_tx_desc";
    }
  });
  const [ledgerRefreshNonce, setLedgerRefreshNonce] = useState(0);
  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdateInfo | null>(null);
  const customerRowRefs = useRef<Array<HTMLTableRowElement | null>>([]);
  const [loadedQuery, setLoadedQuery] = useState("");
  const pendingOpenRef = useRef(false);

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

  const refreshData = useCallback(
    async (shopId: string, q: string, activeFilter: CustomerFilter) => {
      const [st, s, list, d, ctx, bk] = await Promise.all([
        api.getSyncStatus(shopId),
        api.getDashboardSummary(shopId),
        api.listCustomersWithBalances(shopId, q, activeFilter),
        api.listRecoverableDrafts(),
        api.getSessionContext(),
        api.getBackupStatus().catch(() => null),
      ]);
      const everyone =
        q === "" && activeFilter === "aktif"
          ? list
          : await api.listCustomersWithBalances(shopId, "", "aktif");
      setPickerCustomers(everyone);
      setBackupStatus(bk);
      setSyncStatus(st);
      setSummary(s);
      setCustomers(list);
      setLedgerRefreshNonce((n) => n + 1);
      setLoadedQuery(q);
      setDrafts(d);
      setSessionCtx(ctx);
    },
    []
  );

  useEffect(() => {
    Promise.all([api.getSessionContext(), api.restoreCachedSession()])
      .then(async ([ctx, cached]) => {
        setSessionCtx(ctx);
        setAuthSession(cached);
        if (cached) {
          await refreshData(ctx.shop_id, "", "aktif");
        }
      })
      .catch((err) => setError(String(err)))
      .finally(() => setAuthChecked(true));
  }, [refreshData]);

  useEffect(() => {
    if (!sessionCtx || !authSession) return;
    const handle = window.setTimeout(() => {
      void refreshData(sessionCtx.shop_id, searchQuery, filter).catch((err) =>
        setError(String(err))
      );
    }, 80);
    return () => window.clearTimeout(handle);
  }, [sessionCtx, authSession, searchQuery, filter, refreshData]);

  const activeUser = authSession?.user ?? null;

  const drawerCustomer = useMemo(
    () => customers.find((c) => c.customer_id === drawerCustomerId) ?? null,
    [customers, drawerCustomerId]
  );

  // Ana liste sıralaması: Son İşlem / Borç (çok→az, az→çok) / İsim (A→Z, Z→A)
  const sortedCustomers = useMemo(() => {
    const arr = [...customers];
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
  }, [customers, sortBy]);

  useEffect(() => {
    try {
      window.localStorage.setItem("veresiye_sort", sortBy);
    } catch {
      /* yok say */
    }
  }, [sortBy]);

  // Seçili satır listede kalsın ve ↑/↓ ile gezerken görünür alana kaysın.
  useEffect(() => {
    setSelectedIndex((prev) => (sortedCustomers.length === 0 ? 0 : Math.min(prev, sortedCustomers.length - 1)));
  }, [sortedCustomers.length]);
  useEffect(() => {
    if (!drawerCustomerId && modal.kind === "none") {
      customerRowRefs.current[selectedIndex]?.scrollIntoView({ block: "nearest", behavior: "auto" });
    }
  }, [selectedIndex, drawerCustomerId, modal.kind]);

  // Güncelleme Merkezi düğmesi için sessiz açılış kontrolü (çevrimdışıysa hiçbir şey yapmaz).
  useEffect(() => {
    if (!authSession) return;
    const id = window.setTimeout(() => {
      void checkForAppUpdate().then((u) => {
        if (u) setAvailableUpdate(u);
      });
    }, 10000);
    return () => window.clearTimeout(id);
  }, [authSession]);

  const closeDrawer = useCallback(() => {
    setDrawerCustomerId(null);
    setSearchQuery("");
    setSelectedIndex(0);
  }, []);

  // Keep the highlighted row valid whenever the result list changes.
  useEffect(() => {
    setSelectedIndex(0);
  }, [searchQuery, filter, sortBy]);

  // Enter pressed before the debounced search finished: open once the matching list arrived.
  useEffect(() => {
    if (!pendingOpenRef.current || loadedQuery !== searchQuery) return;
    pendingOpenRef.current = false;
    const first = sortedCustomers[0];
    if (first) setDrawerCustomerId(first.customer_id);
  }, [sortedCustomers, loadedQuery, searchQuery]);

  // Keyboard-only flow: the search box (or the drawer's amount box) always has focus.
  useEffect(() => {
    if (!authSession || modal.kind !== "none") return;
    const id = window.setTimeout(() => {
      const target = drawerCustomerId
        ? document.querySelector<HTMLInputElement>('[data-autofocus="drawer-amount"]')
        : searchInputRef.current;
      target?.focus();
      // Defterden dönünce arama metni seçili gelir: yazınca eskisinin yerine geçer, Esc temizler.
      if (!drawerCustomerId) target?.select();
    }, 50);
    return () => window.clearTimeout(id);
  }, [authSession, modal.kind, drawerCustomerId]);

  // Typing anywhere on the list screen goes straight into the search box.
  useEffect(() => {
    if (!authSession) return;
    const onKey = (e: KeyboardEvent) => {
      if (modal.kind !== "none" || drawerCustomerId) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) {
        return;
      }
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [authSession, modal.kind, drawerCustomerId]);

  const shortcutHandlers = useMemo(
    () => ({
      onFocusSearch: () => {
        if (!authSession) return;
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      },
      onQuickDebt: () => {
        if (!authSession) return;
        if (pickerCustomers.length === 0) {
          setModal({ kind: "customer", editing: null });
          return;
        }
        setModal({ kind: "debt", customerId: drawerCustomerId ?? undefined });
      },
      onQuickCollection: () => {
        if (!authSession || pickerCustomers.length === 0) return;
        setModal({
          kind: "collection",
          customerId: drawerCustomerId ?? undefined,
        });
      },
      onNewCustomer: () => {
        if (!authSession) return;
        setModal({ kind: "customer", editing: null });
      },
      onEscape: () => {
        if (modal.kind !== "none") {
          setModal({ kind: "none" });
        } else if (drawerCustomerId) {
          closeDrawer();
        } else if (searchQuery !== "") {
          // Ana ekranda Esc: aramayı temizle, tüm liste görünsün.
          setSearchQuery("");
          searchInputRef.current?.focus();
        }
      },
    }),
    [authSession, pickerCustomers, drawerCustomerId, modal.kind, closeDrawer, searchQuery]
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

  const handleManualBackup = async () => {
    try {
      const path = await api.createManualBackup();
      showToast(`Yedek oluşturuldu: ${path.split(/[\\/]/).pop()}`);
      void api.gdriveUploadLatest().catch(() => undefined);
      if (sessionCtx) await refreshData(sessionCtx.shop_id, searchQuery, filter);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleLockOrLogout = async (fullLogout: boolean) => {
    if (fullLogout) {
      await api.logout();
    }
    setAuthSession(null);
    setDrawerCustomerId(null);
    setModal({ kind: "none" });
  };

  const reloadAll = async () => {
    if (!sessionCtx) return;
    await refreshData(sessionCtx.shop_id, searchQuery, filter);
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
            await refreshData(sessionCtx.shop_id, "", "aktif");
          }
        }}
      />
    );
  }

  const syncBadge = (() => {
    if (!syncStatus || syncStatus.status === "offline") {
      return {
        text: `Çevrimdışı · ${syncStatus?.pending_count ?? 0} bekliyor`,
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

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setModal({ kind: "import_wizard" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <FileUp className="h-3.5 w-3.5 text-indigo-600" />
              Veri Aktar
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
              onClick={() => setModal({ kind: "debtors" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <Users className="h-3.5 w-3.5 text-rose-600" />
              Borçlu Listesi
            </button>

            <button
              type="button"
              onClick={() => setModal({ kind: "wa_summary" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
              WhatsApp Özet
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
              onClick={() => void handleManualBackup()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
            >
              <DatabaseBackup className="h-3.5 w-3.5 text-blue-600" />
              Yedek Al
            </button>
            {activeUser.role === "admin" && (
              <button
                type="button"
                onClick={() => setModal({ kind: "restore" })}
                title="Uygulamanın kendi yedeğini indir (.db) veya yedekten geri yükle"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                Yedekle / Yükle (.db)
              </button>
            )}
            <button
              type="button"
              onClick={() => setModal({ kind: "update_center" })}
              title="Sürüm notları ve güncelleme"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                availableUpdate
                  ? "border-blue-500 bg-blue-600 text-white hover:bg-blue-700"
                  : "border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              }`}
            >
              <DownloadCloud className="h-3.5 w-3.5" />
              {availableUpdate ? `Güncelle (v${availableUpdate.version})` : "Güncelleme"}
            </button>
            <span
              className="hidden text-xs text-slate-500 lg:inline"
              title={
                backupStatus
                  ? `Otomatik yedek her 30 dakikada bir alınır.\nKlasör: ${backupStatus.mirror_dir ?? backupStatus.backup_dir}`
                  : ""
              }
            >
              {backupStatus?.last_backup_at
                ? `Son yedek: ${new Date(backupStatus.last_backup_at).toLocaleTimeString("tr-TR", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`
                : "Yedek: bekleniyor"}
            </span>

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
        <UpdateBanner onBeforeInstall={() => api.createManualBackup()} />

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
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSelectedIndex((i) => Math.min(i + 1, Math.max(sortedCustomers.length - 1, 0)));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSelectedIndex((i) => Math.max(i - 1, 0));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    if (loadedQuery !== searchQuery) {
                      pendingOpenRef.current = true;
                      return;
                    }
                    // Arama kutusu boşken de ↑/↓ ile seçilen müşteri Enter ile açılır.
                    const target = sortedCustomers[selectedIndex] ?? sortedCustomers[0];
                    if (target) setDrawerCustomerId(target.customer_id);
                  }
                }}
                placeholder="Ad, lakap, telefon veya adres yaz... [↑↓ listede gez · Enter: deftere gir · Esc: temizle]"
                className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 pl-10 pr-4 text-sm focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  setModal({
                    kind: "debt",
                    customerId: drawerCustomerId ?? undefined,
                  })
                }
                disabled={pickerCustomers.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <PlusCircle className="h-4 w-4" />
                Borç Ekle (F2 / F5)
              </button>
              <button
                type="button"
                onClick={() =>
                  setModal({
                    kind: "collection",
                    customerId: drawerCustomerId ?? undefined,
                  })
                }
                disabled={pickerCustomers.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <MinusCircle className="h-4 w-4" />
                Tahsilat Al (F3 / F6)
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

          <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {FILTER_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilter(t.id)}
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
            <label className="flex items-center gap-1.5 text-xs text-slate-500">
              <ArrowUpDown className="h-3.5 w-3.5" />
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as CustomerSortKey);
                  searchInputRef.current?.focus();
                }}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value="last_tx_desc">Son İşleme Göre (En Yeni Üstte)</option>
                <option value="balance_desc">Borç Tutarı (Çok → Az)</option>
                <option value="balance_asc">Borç Tutarı (Az → Çok)</option>
                <option value="name_asc">İsme Göre (A → Z)</option>
                <option value="name_desc">İsme Göre (Z → A)</option>
              </select>
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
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
                      <strong>Veri Aktar</strong> ile eski programdan aktarabilirsiniz.
                    </td>
                  </tr>
                ) : (
                  sortedCustomers.map((c, idx) => (
                    <tr
                      key={c.customer_id}
                      ref={(el) => {
                        customerRowRefs.current[idx] = el;
                      }}
                      onClick={() => {
                        setSelectedIndex(idx);
                        setDrawerCustomerId(c.customer_id);
                      }}
                      className={`cursor-pointer transition ${
                        idx === selectedIndex
                          ? "bg-blue-50 ring-1 ring-inset ring-blue-400 dark:bg-blue-950/50 dark:ring-blue-600"
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                      }`}
                    >
                      <td className="py-3 pr-3">
                        <button
                          type="button"
                          onClick={() => setDrawerCustomerId(c.customer_id)}
                          className="text-left hover:underline"
                        >
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {c.full_name}
                          </div>
                          {c.nickname && (
                            <div className="text-xs text-slate-500">{c.nickname}</div>
                          )}
                        </button>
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
                            onClick={() => setDrawerCustomerId(c.customer_id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <BookOpen className="h-3.5 w-3.5" /> Defter
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* Modals & Drawer */}
      {modal.kind === "debtors" && (
        <DebtorListModal
          shopId={sessionCtx.shop_id}
          shopName={sessionCtx.shop_name}
          onClose={() => setModal({ kind: "none" })}
          onOpenCustomer={(id) => {
            setModal({ kind: "none" });
            setDrawerCustomerId(id);
          }}
        />
      )}
      {modal.kind === "wa_summary" && (
        <WhatsAppSummaryModal
          shopId={sessionCtx.shop_id}
          shopName={sessionCtx.shop_name}
          onClose={() => setModal({ kind: "none" })}
        />
      )}
      {modal.kind === "update_center" && (
        <UpdateModal
          availableUpdate={availableUpdate}
          onUpdateFound={setAvailableUpdate}
          onBeforeInstall={() => api.createManualBackup()}
          onClose={() => setModal({ kind: "none" })}
        />
      )}
      {modal.kind === "restore" && (
        <RestoreModal activeUser={activeUser} onClose={() => setModal({ kind: "none" })} />
      )}
      {modal.kind === "customer" && (
        <CustomerModal
          shopId={sessionCtx.shop_id}
          activeUser={activeUser}
          editingCustomer={modal.editing}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onSaved={async (saved) => {
            setModal({ kind: "none" });
            await reloadAll();
            showToast(`${saved.full_name} kaydedildi.`);
          }}
        />
      )}

      {modal.kind === "debt" && (
        <DebtModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customers={pickerCustomers}
          preselectedCustomerId={modal.customerId}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onCommitted={async () => {
            setModal({ kind: "none" });
            await reloadAll();
            showToast("Borç kaydı deftere eklendi.");
          }}
        />
      )}

      {modal.kind === "collection" && (
        <CollectionModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customers={pickerCustomers}
          preselectedCustomerId={modal.customerId}
          initialDraft={modal.draft}
          onClose={() => setModal({ kind: "none" })}
          onCommitted={async () => {
            setModal({ kind: "none" });
            await reloadAll();
            showToast("Tahsilat kaydedildi.");
          }}
        />
      )}

      {modal.kind === "sync_settings" && (
        <SyncSettingsModal
          shopId={sessionCtx.shop_id}
          activeUser={activeUser}
          syncStatus={syncStatus}
          onClose={() => setModal({ kind: "none" })}
          onUpdated={() => void reloadAll()}
        />
      )}

      {modal.kind === "import_wizard" && (
        <ImportWizardModal
          shopId={sessionCtx.shop_id}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          existingCustomers={customers}
          onClose={() => setModal({ kind: "none" })}
          onImported={() => void reloadAll()}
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

      {drawerCustomer && (
        <CustomerLedgerDrawer
          shopId={sessionCtx.shop_id}
          shopName={sessionCtx.shop_name}
          deviceId={sessionCtx.device_id}
          activeUser={activeUser}
          customer={drawerCustomer}
          refreshNonce={ledgerRefreshNonce}
          modalOpen={modal.kind !== "none"}
          onClose={closeDrawer}
          onEditCustomer={(cust) => setModal({ kind: "customer", editing: cust })}
          onQuickDebt={(cid) => setModal({ kind: "debt", customerId: cid })}
          onQuickCollection={(cid) => setModal({ kind: "collection", customerId: cid })}
          onLedgerChanged={() => void reloadAll()}
        />
      )}
    </div>
  );
}

export default App;
