import { useEffect, useRef, useState } from "react";
import { DatabaseBackup, X } from "lucide-react";
import { api } from "../lib/api";
import { open } from "@tauri-apps/plugin-shell";
import type { BackupFileInfo, DriveBackup, GDriveStatus, UserSummary } from "../types/domain";

interface Item {
  key: string;
  name: string;
  size_bytes: number;
  path?: string;
  driveId?: string;
}

interface RestoreModalProps {
  activeUser: UserSummary;
  onClose: () => void;
}

function parseStamp(filename: string): string {
  const m = filename.match(/(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})?/);
  if (!m) return filename;
  return `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}`;
}

export function RestoreModal({ activeUser, onClose }: RestoreModalProps) {
  const [local, setLocal] = useState<BackupFileInfo[]>([]);
  const [drive, setDrive] = useState<DriveBackup[]>([]);
  const [gd, setGd] = useState<GDriveStatus | null>(null);
  const [gdBusy, setGdBusy] = useState(false);
  const files: Item[] = [
    ...local.map((f) => ({ key: f.path, name: f.filename, size_bytes: f.size_bytes, path: f.path })),
    ...drive
      .filter((d) => !local.some((l) => l.filename === d.name))
      .map((d) => ({ key: `drive:${d.id}`, name: d.name, size_bytes: d.size_bytes, driveId: d.id })),
  ].sort((a, b) => b.name.localeCompare(a.name));
  const [selected, setSelected] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extraDir, setExtraDir] = useState("");
  const [dirMsg, setDirMsg] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const isAdmin = activeUser.role === "admin";

  useEffect(() => {
    api
      .listLocalBackups()
      .then(setLocal)
      .catch((e) => setError(String(e)));
    void refreshDrive();
    api.getExtraBackupDir().then(setExtraDir).catch(() => undefined);
    rootRef.current?.focus();
  }, []);

  const refreshDrive = async () => {
    try {
      const st = await api.gdriveStatus();
      setGd(st);
      if (st.connected) setDrive(await api.gdriveListBackups());
    } catch (e) {
      setDirMsg(`Drive: ${String(e)}`);
    }
  };

  const connectDrive = async () => {
    setGdBusy(true);
    setDirMsg("Tarayıcıda Google girişini tamamla...");
    try {
      const url = await api.gdriveStartAuth();
      const waiting = api.gdriveFinishAuth();
      await open(url);
      const st = await waiting;
      setGd(st);
      setDirMsg("Google Drive bağlandı, ilk yedek yükleniyor...");
      await api.createManualBackup();
      await api.gdriveUploadLatest();
      await refreshDrive();
      setDirMsg("Google Drive bağlandı ve ilk yedek yüklendi.");
    } catch (e) {
      setDirMsg(`Hata: ${String(e)}`);
    }
    setGdBusy(false);
    rootRef.current?.focus();
  };

  const disconnectDrive = async () => {
    await api.gdriveDisconnect();
    setDrive([]);
    await refreshDrive();
  };

  const saveDir = async () => {
    setDirMsg(null);
    try {
      await api.setExtraBackupDir(extraDir);
      if (extraDir.trim()) await api.createManualBackup();
      setLocal(await api.listLocalBackups());
      setDirMsg(extraDir.trim() ? "Kaydedildi, ilk yedek bu klasöre alındı." : "Ek klasör kapatıldı.");
    } catch (e) {
      setDirMsg(`Hata: ${String(e)}`);
    }
    rootRef.current?.focus();
  };

  const doRestore = async () => {
    const f = files[selected];
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      let path = f.path;
      if (!path && f.driveId) path = await api.gdriveDownloadBackup(f.driveId, f.name);
      if (!path) throw new Error("Yedek dosyası bulunamadı");
      await api.restoreFromBackup(path, activeUser.id);
      window.location.reload();
    } catch (e) {
      setError(String(e));
      setBusy(false);
      setConfirming(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (busy) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (confirming) setConfirming(false);
      else onClose();
    } else if (!confirming && e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(files.length - 1, i + 1));
    } else if (!confirming && e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!isAdmin || files.length === 0) return;
      if (confirming) void doRestore();
      else setConfirming(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={rootRef}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl outline-none dark:bg-slate-900"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <DatabaseBackup className="h-4 w-4 text-blue-600" /> Yedekten Geri Yükle
          </h2>
          <button type="button" onClick={onClose} aria-label="Kapat">
            <X className="h-4 w-4" />
          </button>
        </div>

        {!isAdmin && (
          <p className="mb-2 rounded bg-amber-50 p-2 text-xs text-amber-800">
            Geri yükleme yalnızca İşletme Sahibi (Admin) içindir.
          </p>
        )}

        {confirming ? (
          <div className="space-y-3">
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              <strong>{parseStamp(files[selected]?.name ?? "")}</strong> tarihli yedek geri
              yüklenecek. Şu anki tüm kayıtlar bu yedekteki hale döner (öncesinde otomatik güvenlik
              yedeği alınır). Emin misin?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="rounded-lg border px-3 py-1.5 text-sm"
              >
                Vazgeç (Esc)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void doRestore()}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white"
              >
                {busy ? "Yükleniyor..." : "Evet, geri yükle (Enter)"}
              </button>
            </div>
          </div>
        ) : (
          <>
            <ul className="max-h-72 space-y-1 overflow-auto">
              {files.length === 0 && (
                <li className="p-3 text-sm text-slate-500">Yedek bulunamadı.</li>
              )}
              {files.map((f, i) => (
                <li key={f.key}>
                  <button
                    type="button"
                    onClick={() => setSelected(i)}
                    onDoubleClick={() => isAdmin && setConfirming(true)}
                    className={`flex w-full justify-between rounded-lg px-3 py-2 text-left text-sm ${
                      i === selected ? "bg-blue-50 ring-1 ring-blue-400 dark:bg-slate-800" : ""
                    }`}
                  >
                    <span className="font-medium">{parseStamp(f.name)}{f.driveId ? " ☁" : ""}</span>
                    <span className="text-xs text-slate-500">
                      {(f.size_bytes / 1024).toFixed(0)} KB
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-4 border-t pt-3 dark:border-slate-700">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="text-xs">
                  <div className="font-semibold">Google Drive</div>
                  <div className="text-slate-500">
                    {gd?.connected
                      ? `Bağlı${gd.email ? `: ${gd.email}` : ""}${
                          gd.last_upload_at
                            ? ` · son yükleme ${new Date(gd.last_upload_at).toLocaleString("tr-TR")}`
                            : ""
                        }`
                      : "Bağlı değil — yedekler yalnızca bu bilgisayarda"}
                  </div>
                  {gd?.last_error && <div className="text-red-600">{gd.last_error}</div>}
                </div>
                {gd?.connected ? (
                  <button type="button" onClick={() => void disconnectDrive()} className="rounded-lg border px-2 py-1 text-xs">
                    Bağlantıyı kes
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={gdBusy}
                    onClick={() => void connectDrive()}
                    className="rounded-lg bg-blue-600 px-2 py-1 text-xs font-semibold text-white"
                  >
                    {gdBusy ? "Bekleniyor..." : "Google ile bağlan"}
                  </button>
                )}
              </div>
              <label className="text-xs font-semibold" htmlFor="extra-dir">
                Google Drive (veya başka) yedek klasörü
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="extra-dir"
                  value={extraDir}
                  onChange={(e) => setExtraDir(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      void saveDir();
                    }
                    if (e.key === "Backspace" || e.key === "Escape") e.stopPropagation();
                  }}
                  placeholder="Örn: G:\Drive'ım\VeresiyePro Yedek"
                  className="flex-1 rounded-lg border px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
                <button
                  type="button"
                  onClick={() => void saveDir()}
                  className="rounded-lg border px-2 py-1 text-xs font-semibold"
                >
                  Kaydet
                </button>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Google Drive masaüstü uygulamasındaki bir klasörü yaz; yedekler oraya da kopyalanır
                ve Drive'a kendiliğinden yüklenir. Bilgisayar bozulursa Drive'dan indirip burada seç.
              </p>
              {dirMsg && <p className="text-[11px] text-blue-700">{dirMsg}</p>}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              ↑↓: yedek seç · Enter: geri yükle · Esc: kapat
            </p>
          </>
        )}
        {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      </div>
    </div>
  );
}
