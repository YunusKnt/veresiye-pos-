import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  DatabaseBackup,
  Download,
  FolderOpen,
  FolderSync,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { api, type BackupFileInfo, type BackupSettings } from "../lib/api";
import { formatDateTR } from "../lib/format";
import type { UserSummary } from "../types/domain";

interface BackupRestoreModalProps {
  activeUser: UserSummary;
  onClose: () => void;
  onRestored: () => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function downloadBase64File(filename: string, b64: string) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: "application/x-sqlite3" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function BackupRestoreModal({ activeUser, onClose, onRestored }: BackupRestoreModalProps) {
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [settings, setSettings] = useState<BackupSettings | null>(null);
  const [mirrorDir, setMirrorDir] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const [list, st] = await Promise.all([api.listLocalBackups(), api.getBackupSettings()]);
      setBackups(list);
      setSettings(st);
      setMirrorDir(st.mirror_backup_dir);
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const handleDownloadBackup = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const [filename, b64] = await api.exportBackupBase64();
      downloadBase64File(filename, b64);
      setMessage(`Son güncel yedek indirildi: ${filename}`);
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (
      !window.confirm(
        `"${file.name}" yedeğini geri yüklemek istediğinize emin misiniz?\n\nMevcut kayıtların otomatik güvenlik yedeği alınacak ve yüklenen yedek aktif veri olarak kabul edilecektir (çakışma olmaz).`
      )
    ) {
      e.target.value = "";
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const buf = await file.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      await api.restoreFromBackupBase64(b64, activeUser.id);
      setMessage("Yedek başarıyla geri yüklendi! Tüm borçlar ve müşteriler güncellendi.");
      await loadData();
      onRestored();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
      e.target.value = "";
    }
  };

  const handleRestoreLocal = async (b: BackupFileInfo) => {
    if (
      !window.confirm(
        `"${b.filename}" yerel yedeğine dönmek istediğinize emin misiniz? Önce şu anki durumun güvenlik yedeği alınır.`
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.restoreFromBackup(b.path, activeUser.id);
      setMessage(`${b.filename} başarıyla geri yüklendi.`);
      await loadData();
      onRestored();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMirror = async (dirToSave?: string) => {
    const target = (dirToSave ?? mirrorDir).trim();
    setBusy(true);
    setError(null);
    try {
      const st = await api.saveBackupSettings(target, settings?.owner_whatsapp_phone ?? "");
      setSettings(st);
      setMirrorDir(st.mirror_backup_dir);
      await api.safeFlushAndBackup();
      setMessage(
        target
          ? `Google Drive / Bulut klasörü bağlandı ve ilk yedek (veresiye_son_yedek.db) hemen kopyalandı!`
          : "Ayna yedek klasörü temizlendi."
      );
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAutoDetectDrive = async () => {
    setError(null);
    try {
      const found = await api.detectCloudDriveDir();
      if (found) {
        setMirrorDir(found);
        await handleSaveMirror(found);
      } else {
        setError(
          "Bilgisayarda 'Google Drive Masaüstü' klasörü otomatik bulunamadı. Google Drive Masaüstü uygulamasını kurup giriş yapınca G:\\Drive'ım\\VeresiyePro_Yedekler şeklinde bağlanacaktır."
        );
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const handleOpenFolder = async (customDir?: string) => {
    try {
      await api.openBackupFolder(customDir);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white">
              <DatabaseBackup className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold">Yedekle &amp; Geri Yükle (VeresiyePro .db)</h2>
              <p className="text-xs text-slate-500">
                Her işlemden sonra otomatik kaydedilir · Yüklenen yedek çakışma yapmadan aktif olur.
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

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {message && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{message}</span>
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Main Download / Upload Actions */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-900 dark:bg-emerald-950/20">
              <div className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                1. Güncel Yedek Dosyasını İndir
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Tüm müşteri ve borçların en son halini tek bir <code>.db</code> dosyası olarak indirir.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDownloadBackup()}
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <Download className="h-4 w-4" /> Yedek İndir (.db)
              </button>
            </div>

            <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 dark:border-blue-900 dark:bg-blue-950/20">
              <div className="text-sm font-bold text-blue-900 dark:text-blue-200">
                2. Yedek Dosyasından Geri Yükle
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                İndirdiğiniz <code>.db</code> dosyasını seçin; çakışma olmadan en son yüklenen kabul edilir.
              </p>
              {activeUser.role === "admin" ? (
                <label className="mt-3 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700">
                  <Upload className="h-4 w-4" /> Yedek Dosyası Seç (.db)
                  <input
                    type="file"
                    accept=".db"
                    disabled={busy}
                    onChange={(e) => void handleUploadRestore(e)}
                    className="hidden"
                  />
                </label>
              ) : (
                <div className="mt-3 flex items-center gap-1 text-xs text-amber-700">
                  <ShieldAlert className="h-4 w-4" /> Yalnızca İşletme Sahibi (Admin) geri yükleyebilir.
                </div>
              )}
            </div>
          </div>

          {/* Local Backup Folder Location + 1-Click Open Folder */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  Bilgisayardaki Otomatik Yedek Klasörü
                </div>
                <div className="mt-0.5 break-all font-mono text-[11px] text-slate-500">
                  {settings?.local_backup_dir || "%APPDATA%\\com.operator.veresiyepro\\backups"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleOpenFolder()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
              >
                <FolderOpen className="h-3.5 w-3.5 text-amber-600" /> Klasörü Aç
              </button>
            </div>
          </div>

          {/* Google Drive / OneDrive Auto Mirror */}
          <div className="rounded-xl border border-blue-200 p-4 dark:border-blue-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-blue-800 dark:text-blue-300">
                <FolderSync className="h-4 w-4 text-blue-600" />
                Google Drive Canlı Ayna Yedek (Telefondan Görünür)
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAutoDetectDrive()}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700"
              >
                <Sparkles className="h-3 w-3" /> Drive Klasörünü Otomatik Bul
              </button>
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Her işlemden sonra <strong>tek bir güncel dosya</strong> (<code>veresiye_son_yedek.db</code>) ve günde 1 arşiv kopyalanır (yüzlerce dosya birikmez). Telefondaki Google Drive uygulamasından anında görürsünüz.
              {settings?.last_tx_backup_at && (
                <> · Son otomatik yedek: <strong>{formatDateTR(settings.last_tx_backup_at)}</strong></>
              )}
            </p>
            <div className="mt-2.5 flex gap-2">
              <input
                type="text"
                value={mirrorDir}
                onChange={(e) => setMirrorDir(e.target.value)}
                placeholder="Örn: G:\Drive'ım\VeresiyePro_Yedekler"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveMirror()}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white dark:text-slate-900"
              >
                Kaydet
              </button>
              {mirrorDir.trim() && (
                <button
                  type="button"
                  onClick={() => void handleOpenFolder(mirrorDir)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700"
                  title="Drive yedek klasörünü aç"
                >
                  <FolderOpen className="h-4 w-4 text-blue-600" />
                </button>
              )}
            </div>
          </div>

          {/* Automatic Local Backups List */}
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
              Bilgisayardaki Otomatik Yedekler ({backups.length})
            </h3>
            {backups.length === 0 ? (
              <p className="text-xs text-slate-400">Henüz yerel yedek dosyası yok.</p>
            ) : (
              <ul className="max-h-44 space-y-1.5 overflow-y-auto">
                {backups.slice(0, 15).map((b) => (
                  <li
                    key={b.path}
                    className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
                  >
                    <div>
                      <span className="font-semibold">{b.filename}</span>{" "}
                      <span className="text-slate-400">
                        ({(b.size_bytes / 1024).toFixed(0)} KB
                        {b.modified_at ? ` · ${formatDateTR(b.modified_at)}` : ""})
                      </span>
                    </div>
                    {activeUser.role === "admin" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRestoreLocal(b)}
                        className="inline-flex items-center gap-1 rounded-md border border-blue-300 px-2.5 py-1 font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300"
                      >
                        <RotateCcw className="h-3 w-3" /> Buna Dön
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
