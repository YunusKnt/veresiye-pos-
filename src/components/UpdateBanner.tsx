import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import type { Update } from "@tauri-apps/plugin-updater";

interface Props {
  /** Kurulumdan hemen önce çağrılır (yedek almak için). Hata verirse güncelleme yine devam eder. */
  onBeforeInstall: () => Promise<unknown>;
}

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * Açılışta ve 4 saatte bir GitHub Releases'teki latest.json'u kontrol eder. Yeni sürüm varsa
 * üstte tek tıkla güncelleme çubuğu gösterir. Veriler AppData'da durur, güncelleme onlara dokunmaz.
 * İmza anahtarı yoksa / çevrimdışıysa sessizce hiçbir şey göstermez.
 */
export function UpdateBanner({ onBeforeInstall }: Props) {
  const updateRef = useRef<Update | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const { check } = await import("@tauri-apps/plugin-updater");
        const u = await check();
        if (!cancelled && u) {
          updateRef.current = u;
          setVersion(u.version);
        }
      } catch {
        // sessiz: tarayıcıda, çevrimdışı veya güncelleyici yapılandırılmamış
      }
    };
    const first = window.setTimeout(() => void run(), 8000);
    const every = window.setInterval(() => void run(), CHECK_EVERY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);

  const install = async () => {
    const u = updateRef.current;
    if (!u || busy) return;
    setBusy(true);
    setError(null);
    try {
      try {
        await onBeforeInstall();
      } catch {
        // yedek alınamasa da otomatik yedekler zaten mevcut; güncellemeyi engelleme
      }
      await u.downloadAndInstall();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      setError(`Güncelleme yapılamadı: ${String(e)}`);
      setBusy(false);
    }
  };

  if (!version) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-300 bg-blue-50 px-4 py-2.5 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200">
      <span className="font-medium">
        {busy
          ? "Güncelleniyor… program kendiliğinden yeniden açılacak."
          : `Yeni sürüm hazır: ${version}. Verileriniz silinmez, önce yedek alınır.`}
        {error && <span className="ml-2 font-semibold text-rose-700">{error}</span>}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => void install()}
        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
      >
        <Download className="h-3.5 w-3.5" />
        Tek Tıkla Güncelle
      </button>
    </div>
  );
}
