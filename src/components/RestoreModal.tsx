import { useEffect, useRef, useState } from "react";
import { DatabaseBackup, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-shell";
import { api } from "../lib/api";
import { formatDateTR, formatKurusToTL } from "../lib/format";
import { downloadBase64File } from "../lib/exporter";
import type {
  BackupFileInfo,
  BackupSummary,
  DriveBackup,
  GDriveStatus,
  UserSummary,
} from "../types/domain";

type Tab = "local" | "drive" | "file";

interface Pending {
  label: string;
  summary: BackupSummary | null;
  run: () => Promise<void>;
}

interface RestoreModalProps {
  activeUser: UserSummary;
  onClose: () => void;
}

/** Dosya adındaki UTC damgasını yerel saate çevirir. */
function stampLabel(filename: string): string {
  const m = filename.match(/(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
  if (!m) return filename;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  return d.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("Dosya okunamadı"));
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.slice(s.indexOf(",") + 1));
    };
    r.readAsDataURL(file);
  });
}

const TAB_LABELS: Record<Tab, string> = {
  local: "Bilgisayardaki yedekler",
  drive: "Google Drive",
  file: "Dosyadan seç",
};
const TABS: Tab[] = ["local", "drive", "file"];

export function RestoreModal({ activeUser, onClose }: RestoreModalProps) {
  const [tab, setTab] = useState<Tab>("local");
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [local, setLocal] = useState<BackupFileInfo[]>([]);
  const [drive, setDrive] = useState<DriveBackup[]>([]);
  const [gd, setGd] = useState<GDriveStatus | null>(null);
  const [gdBusy, setGdBusy] = useState(false);
  const [selected, setSelected] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extraDir, setExtraDir] = useState("");
  const [dirMsg, setDirMsg] = useState<string | null>(null);

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      const [name, b64] = await api.exportBackupBase64();
      downloadBase64File(name, b64);
      setExportMsg(`İndirildi: ${name} (İndirilenler klasörü)`);
    } catch (err) {
      setError(String(err));
    } finally {
      setExporting(false);
    }
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isAdmin = activeUser.role === "admin";

  const driveNames = new Set(drive.map((d) => d.name));
  const rows =
    tab === "local"
      ? local.map((f) => ({
          key: f.path,
          name: f.filename,
          size: f.size_bytes,
          onDrive: driveNames.has(f.filename),
        }))
      : tab === "drive"
        ? drive.map((d) => ({ key: d.id, name: d.name, size: d.size_bytes, onDrive: true }))
        : [];

  const refreshDrive = async () => {
    try {
      const st = await api.gdriveStatus();
      setGd(st);
      if (st.connected) setDrive(await api.gdriveListBackups());
      else setDrive([]);
    } catch (e) {
      setDirMsg(`Drive: ${String(e)}`);
    }
  };

  useEffect(() => {
    api
      .listLocalBackups()
      .then(setLocal)
      .catch((e) => setError(String(e)));
    void refreshDrive();
    api.getExtraBackupDir().then(setExtraDir).catch(() => undefined);
    rootRef.current?.focus();
  }, []);

  const switchTab = (t: Tab) => {
    setTab(t);
    setSelected(0);
    setPending(null);
    setError(null);
  };

  const prepare = async (label: string, path: string) => {
    let summary: BackupSummary | null = null;
    try {
      summary = await api.getBackupSummary(path);
    } catch (e) {
      setError(`Yedek okunamadı: ${String(e)}`);
      return;
    }
    setPending({
      label,
      summary,
      run: async () => {
        await api.restoreFromBackup(path, activeUser.id);
      },
    });
  };

  const askRestore = async () => {
    if (!isAdmin || busy) return;
    if (tab === "file") {
      fileRef.current?.click();
      return;
    }
    const r = rows[selected];
    if (!r) return;
    const label = `${stampLabel(r.name)} tarihli yedek`;
    setError(null);
    if (tab === "local") {
      await prepare(label, r.key);
    } else {
      setBusy(true);
      setDirMsg("Yedek Drive'dan indiriliyor...");
      try {
        const path = await api.gdriveDownloadBackup(r.key, r.name);
        setDirMsg(null);
        await prepare(`${label} (Google Drive)`, path);
      } catch (e) {
        setError(String(e));
      }
      setBusy(false);
    }
  };

  const onFilePicked = async (file: File | undefined) => {
    if (!file) return;
    try {
      const b64 = await readAsBase64(file);
      const path = await api.stageUploadedBackup(b64);
      await prepare(`"${file.name}" dosyası`, path);
    } catch (e) {
      setError(String(e));
    }
    if (fileRef.current) fileRef.current.value = "";
    rootRef.current?.focus();
  };

  const doRestore = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await pending.run();
      window.location.reload();
    } catch (e) {
      setError(String(e));
      setBusy(false);
      setPending(null);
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
      setLocal(await api.listLocalBackups());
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

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (busy) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (pending) setPending(null);
      else onClose();
    } else if (!pending && e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(rows.length - 1, i + 1));
    } else if (!pending && e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(0, i - 1));
    } else if (!pending && e.key === "ArrowRight") {
      e.preventDefault();
      switchTab(TABS[(TABS.indexOf(tab) + 1) % TABS.length]);
    } else if (!pending && e.key === "ArrowLeft") {
      e.preventDefault();
      switchTab(TABS[(TABS.indexOf(tab) + TABS.length - 1) % TABS.length]);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (pending) void doRestore();
      else void askRestore();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={rootRef}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="max-h-[92vh] w-full max-w-lg overflow-auto rounded-2xl bg-white p-5 shadow-xl outline-none dark:bg-slate-900"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <DatabaseBackup className="h-4 w-4 text-blue-600" /> Yedekle / Geri Yükle (.db)
          </h2>
          <button type="button" onClick={onClose} aria-label="Kapat">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 dark:border-blue-900 dark:bg-blue-950/40">
          <div className="text-xs text-blue-900 dark:text-blue-200">
            <strong>Yedekle:</strong> güncel verinin tam kopyasını (.db) istediğin yere indir — USB, Drive,
            e-posta. Geri yüklemek için aşağıdaki <strong>Dosyadan</strong> sekmesini kullan.
          </div>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {exporting ? "Hazırlanıyor..." : "Güncel Yedeği İndir (.db)"}
          </button>
          {exportMsg && <p className="w-full text-[11px] font-semibold text-blue-800 dark:text-blue-200">{exportMsg}</p>}
        </div>

        {!isAdmin && (
          <p className="mb-2 rounded bg-amber-50 p-2 text-xs text-amber-800">
            Geri yükleme yalnızca İşletme Sahibi (Admin) içindir.
          </p>
        )}

        {pending ? (
          <div className="space-y-3">
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              <strong>{pending.label}</strong> geri yüklenecek. Şu anki tüm kayıtlar bu yedekteki
              hale döner (öncesinde otomatik güvenlik yedeği alınır). Emin misin?
            </p>
            {pending.summary && (
              <div className="rounded-lg border bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800">
                <div className="mb-1 text-xs font-semibold text-slate-500">
                  Bu yedekte bulunanlar
                </div>
                <div className="flex justify-between">
                  <span>Toplam alacak</span>
                  <strong>{formatKurusToTL(pending.summary.total_receivable_kurus)}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Müşteri / borçlu</span>
                  <strong>
                    {pending.summary.customer_count} / {pending.summary.debtor_count}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span>Hareket sayısı</span>
                  <strong>{pending.summary.entry_count}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Son hareket</span>
                  <strong>
                    {pending.summary.last_entry_at
                      ? formatDateTR(pending.summary.last_entry_at)
                      : "-"}
                  </strong>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPending(null)}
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
            <div className="mb-2 flex gap-1 text-xs">
              {TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => switchTab(t)}
                  className={`rounded-lg px-2.5 py-1 font-semibold ${
                    t === tab
                      ? "bg-blue-600 text-white"
                      : "border text-slate-600 dark:border-slate-700 dark:text-slate-300"
                  }`}
                >
                  {TAB_LABELS[t]}
                </button>
              ))}
            </div>

            {tab === "file" ? (
              <div className="rounded-lg border border-dashed p-4 text-center text-sm dark:border-slate-700">
                <p className="mb-2 text-slate-600 dark:text-slate-300">
                  Drive'dan veya USB'den indirdiğin yedek dosyasını (.db) seç.
                </p>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => fileRef.current?.click()}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  Dosya seç... (Enter)
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".db,application/octet-stream"
                  className="hidden"
                  onChange={(e) => void onFilePicked(e.target.files?.[0])}
                />
              </div>
            ) : (
              <ul className="max-h-60 space-y-1 overflow-auto">
                {tab === "drive" && !gd?.connected && (
                  <li className="p-3 text-sm text-slate-500">
                    Google Drive bağlı değil. Aşağıdan "Google ile bağlan"a bas.
                  </li>
                )}
                {rows.length === 0 && (tab === "local" || gd?.connected) && (
                  <li className="p-3 text-sm text-slate-500">Yedek bulunamadı.</li>
                )}
                {rows.map((r, i) => (
                  <li key={r.key}>
                    <button
                      type="button"
                      onClick={() => setSelected(i)}
                      onDoubleClick={() => {
                        setSelected(i);
                        void askRestore();
                      }}
                      className={`flex w-full justify-between rounded-lg px-3 py-2 text-left text-sm ${
                        i === selected ? "bg-blue-50 ring-1 ring-blue-400 dark:bg-slate-800" : ""
                      }`}
                    >
                      <span className="font-medium">
                        {stampLabel(r.name)}
                        {r.onDrive ? "  ☁" : ""}
                      </span>
                      <span className="text-xs text-slate-500">{(r.size / 1024).toFixed(0)} KB</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <p className="mt-2 text-xs text-slate-500">
              ←→: kaynak seç · ↑↓: yedek seç · Enter: geri yükle · Esc: kapat · ☁ = Drive'da da var
            </p>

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
                  <button
                    type="button"
                    onClick={() => void disconnectDrive()}
                    className="rounded-lg border px-2 py-1 text-xs"
                  >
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
                Ek yedek klasörü (isteğe bağlı: USB, OneDrive vb.)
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
                  placeholder="Örn: D:\VeresiyePro Yedek"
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
              {dirMsg && <p className="mt-1 text-[11px] text-blue-700">{dirMsg}</p>}
            </div>
          </>
        )}
        {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      </div>
    </div>
  );
}
