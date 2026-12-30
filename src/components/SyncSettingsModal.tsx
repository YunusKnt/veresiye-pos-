import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Cloud, FolderSync, MessageCircle, RefreshCw, UserPlus, X } from "lucide-react";
import { api } from "../lib/api";
import { formatDateTR } from "../lib/format";
import { openOwnerDailyBackupWhatsApp } from "../lib/whatsapp";
import type {
  CustomerBalance,
  DashboardSummary,
  SyncStatusInfo,
  UserSummary,
} from "../types/domain";

interface SyncSettingsModalProps {
  shopId: string;
  shopName: string;
  activeUser: UserSummary;
  syncStatus: SyncStatusInfo | null;
  summary: DashboardSummary | null;
  customers: CustomerBalance[];
  onClose: () => void;
  onUpdated: () => void;
}

export function SyncSettingsModal({
  shopId,
  shopName,
  activeUser,
  syncStatus,
  summary,
  customers,
  onClose,
  onUpdated,
}: SyncSettingsModalProps) {
  const [supabaseUrl, setSupabaseUrl] = useState(syncStatus?.supabase_url ?? "");
  const [supabaseKey, setSupabaseKey] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [showAdvancedCloud, setShowAdvancedCloud] = useState(Boolean(syncStatus?.is_configured));

  // Google Drive / OneDrive auto-mirror backup & Owner WhatsApp backup phone
  const [mirrorDir, setMirrorDir] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("");
  const [lastTxBackup, setLastTxBackup] = useState<string | null>(null);

  // Admin-only new cashier fields
  const [cashierName, setCashierName] = useState("");
  const [cashierContact, setCashierContact] = useState("");
  const [cashierPassword, setCashierPassword] = useState("");
  const [cashierPin, setCashierPin] = useState("");

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getBackupSettings()
      .then((bs) => {
        setMirrorDir(bs.mirror_backup_dir);
        setOwnerPhone(bs.owner_whatsapp_phone);
        setLastTxBackup(bs.last_tx_backup_at);
      })
      .catch(() => {});
  }, []);

  const handleSaveBackupSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const saved = await api.saveBackupSettings(mirrorDir, ownerPhone);
      setMirrorDir(saved.mirror_backup_dir);
      setOwnerPhone(saved.owner_whatsapp_phone);
      setMessage(
        "Otomatik yedekleme ayarları kaydedildi. Her işlemden sonra yerel + Google Drive klasörüne otomatik yedek alınır."
      );
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSendWhatsAppBackup = async () => {
    setError(null);
    const ok = await openOwnerDailyBackupWhatsApp(shopName, ownerPhone, summary, customers);
    if (!ok) {
      setError("Önce geçerli bir sahip cep telefonu (05XX...) girip kaydedin.");
    }
  };

  const handleSaveCloud = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await api.configureCloudSync({
        shop_id: shopId,
        supabase_url: supabaseUrl.trim(),
        supabase_anon_key: supabaseKey.trim(),
      });
      setMessage("Bulut senkronizasyon ayarları kaydedildi.");
      onUpdated();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSyncNow = async () => {
    setError(null);
    setMessage(null);
    setSyncing(true);
    try {
      const res = await api.syncNow(shopId);
      setMessage(
        `Senkronizasyon tamamlandı: ${res.pushed_count} gönderildi, ${res.pulled_ledger_entries} hareket / ${res.pulled_customers} cari alındı.`
      );
      onUpdated();
    } catch (err) {
      setError(String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleAddCashier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const created = await api.createCashierUser({
        admin_user_id: activeUser.id,
        shop_id: shopId,
        full_name: cashierName.trim(),
        email_or_phone: cashierContact.trim(),
        password: cashierPassword,
        pin: cashierPin,
      });
      setMessage(`Kasiyer eklendi: ${created.full_name} (4 haneli PIN aktif).`);
      setCashierName("");
      setCashierContact("");
      setCashierPassword("");
      setCashierPin("");
      onUpdated();
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <FolderSync className="h-5 w-5 text-emerald-600" />
            <h2 className="text-lg font-bold">Otomatik Yedek &amp; Ekip</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {message && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {message}
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Every-Transaction Auto-Backup + Google Drive Mirror + WhatsApp Phone Summary */}
          <form
            onSubmit={(e) => void handleSaveBackupSettings(e)}
            className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/20"
          >
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                <FolderSync className="h-4 w-4" /> Her İşlemde Otomatik Yedek + Google Drive
              </h3>
              {lastTxBackup && (
                <span className="text-[11px] text-slate-500">
                  Son anlık yedek: {formatDateTR(lastTxBackup)}
                </span>
              )}
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                Google Drive / OneDrive Yedek Klasörü (Opsiyonel)
              </label>
              <input
                type="text"
                value={mirrorDir}
                onChange={(e) => setMirrorDir(e.target.value)}
                placeholder="Örn: G:\Drive'ım\VeresiyePro_Yedek"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                PC'de Google Drive kuruluysa buraya klasör yolunu yaz; her borç/tahsilatta yedek otomatik Google hesabına kopyalanır.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                İşletme Sahibi WhatsApp Telefonu (Günlük Özet Yedek)
              </label>
              <div className="flex gap-2">
                <input
                  type="tel"
                  value={ownerPhone}
                  onChange={(e) => setOwnerPhone(e.target.value)}
                  placeholder="05XX XXX XX XX"
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="button"
                  onClick={() => void handleSendWhatsAppBackup()}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Özet At
                </button>
              </div>
            </div>

            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900"
            >
              Yedekleme Ayarlarını Kaydet
            </button>
          </form>

          {/* Admin-Only Cashier Creation */}
          {activeUser.role === "admin" && (
            <form
              onSubmit={(e) => void handleAddCashier(e)}
              className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50"
            >
              <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                <UserPlus className="h-4 w-4 text-blue-600" /> Yeni Kasiyer Hesabı Ekle (Admin)
              </h3>
              <p className="text-[11px] text-slate-500">
                Dükkanda kasa başında çalışan başka biri varsa kendi 4 haneli PIN kodu ile giriş yapması için hesap ekleyebilirsiniz.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={cashierName}
                  onChange={(e) => setCashierName(e.target.value)}
                  placeholder="Ad Soyad"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  type="text"
                  required
                  value={cashierContact}
                  onChange={(e) => setCashierContact(e.target.value)}
                  placeholder="Telefon veya E-posta"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  type="password"
                  required
                  value={cashierPassword}
                  onChange={(e) => setCashierPassword(e.target.value)}
                  placeholder="Şifre (min 4 karakter)"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  type="text"
                  required
                  maxLength={4}
                  value={cashierPin}
                  onChange={(e) => setCashierPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  placeholder="4 Haneli Kasa PIN"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 dark:bg-white dark:text-slate-900"
              >
                Kasiyer Oluştur
              </button>
            </form>
          )}

          {/* Optional Advanced Multi-PC Cloud Sync Accordion (Hidden by default) */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowAdvancedCloud((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/60"
            >
              <div>
                <div className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200">
                  <Cloud className="h-4 w-4 text-slate-400" />
                  Gelişmiş: Çoklu Bilgisayar Bulut Bağlantısı (İsteğe Bağlı)
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  İleride birden fazla kasa bilgisayarı bağlamak isterseniz buradan açabilirsiniz. Tek bilgisayar + Google Drive için gerekmez.
                </p>
              </div>
              {showAdvancedCloud ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
              )}
            </button>

            {showAdvancedCloud && (
              <div className="space-y-4 border-t border-slate-200 p-4 dark:border-slate-800">
                <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                  <div className="text-xs">
                    <div className="font-bold">
                      Bulut Durumu:{" "}
                      {!syncStatus?.is_configured
                        ? "Kapalı (Yerel + Google Drive Modu)"
                        : syncStatus.status === "synced"
                        ? "Senkronize"
                        : syncStatus.status === "error"
                        ? "Hata"
                        : `Beklemede (${syncStatus.pending_count ?? 0} kayıt)`}
                    </div>
                    {syncStatus?.is_configured && (
                      <div className="mt-0.5 text-slate-500">
                        Son senkronizasyon: {formatDateTR(syncStatus?.last_synced_at ?? null)}
                      </div>
                    )}
                    {syncStatus?.last_error && (
                      <div className="mt-1 text-rose-600">{syncStatus.last_error}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={syncing || !syncStatus?.is_configured}
                    onClick={() => void handleSyncNow()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                    Şimdi Senkronize Et
                  </button>
                </div>

                <form onSubmit={(e) => void handleSaveCloud(e)} className="space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    Supabase / PostgreSQL Bulut Bağlantısı
                  </h3>
                  <input
                    type="url"
                    value={supabaseUrl}
                    onChange={(e) => setSupabaseUrl(e.target.value)}
                    placeholder="https://proje-id.supabase.co"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="password"
                    value={supabaseKey}
                    onChange={(e) => setSupabaseKey(e.target.value)}
                    placeholder="Supabase Anon / Publishable Key"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    className="rounded-lg border border-slate-300 px-4 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    Bağlantıyı Kaydet
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
