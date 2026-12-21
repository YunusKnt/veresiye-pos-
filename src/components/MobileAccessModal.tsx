import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Smartphone, X } from "lucide-react";
import { api, type MobileAccessInfo } from "../lib/api";

interface MobileAccessModalProps {
  onClose: () => void;
}

/** Telefonun bir kez QR okutarak bağlandığı pencere. */
export function MobileAccessModal({ onClose }: MobileAccessModalProps) {
  const [info, setInfo] = useState<MobileAccessInfo | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [fwMsg, setFwMsg] = useState<string | null>(null);

  const url = info?.tailscale_url ?? info?.lan_url ?? null;

  useEffect(() => {
    const load = () => api.mobileAccessInfo().then(setInfo).catch((e) => setError(String(e)));
    load();
    // Tailscale sonradan açılırsa adres kendiliğinden güncellensin.
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!url) {
      setQr(null);
      return;
    }
    QRCode.toDataURL(url, { width: 260, margin: 1 }).then(setQr).catch(() => setQr(null));
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const reset = async () => {
    try {
      setInfo(await api.mobileResetToken());
      setConfirmReset(false);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="max-h-[95vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-lg font-bold">
            <Smartphone className="h-5 w-5 text-blue-600" /> Telefondan Bağlan
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {(error || info?.error) && (
          <div className="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error ?? info?.error}
          </div>
        )}

        <div className="flex flex-col gap-5 sm:flex-row">
          <div className="flex shrink-0 flex-col items-center">
            {qr ? (
              <img src={qr} alt="Telefon bağlantı QR kodu" className="h-56 w-56 rounded-xl border border-slate-200" />
            ) : (
              <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500">
                {info ? "Bu bilgisayar bir ağa bağlı değil." : "Hazırlanıyor..."}
              </div>
            )}
            <div
              className={`mt-2 rounded-full px-3 py-1 text-xs font-bold ${
                info?.tailscale_url
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {info?.tailscale_url ? "Her yerden çalışır (Tailscale)" : "Sadece dükkân Wi-Fi'sinde çalışır"}
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-3 text-sm">
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>iPhone kamerasını QR koda tutun, çıkan bağlantıya dokunun.</li>
              <li>
                Açılan sayfada alttaki <b>Paylaş</b> düğmesi → <b>Ana Ekrana Ekle</b>. Artık uygulama gibi açılır.
              </li>
              <li>Telefondan yazılan borç ve tahsilatlar bu bilgisayardaki deftere anında işlenir.</li>
            </ol>

            {!info?.tailscale_url && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
                <b>Dükkân dışından da girmek için:</b> Tailscale&apos;i (ücretsiz) hem bu bilgisayara
                (tailscale.com/download) hem iPhone&apos;a (App Store) kurun ve ikisinde de{" "}
                <b>aynı hesapla</b> giriş yapın. Bu pencere birkaç saniye içinde kendiliğinden yeni QR koda
                geçer; telefonu o QR ile yeniden bağlayın.
              </div>
            )}
            {info?.tailscale_url && (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-emerald-950">
                Dışarıdayken telefonda Tailscale uygulamasının açık (bağlı) olması yeterli. Bu bilgisayar ve
                VeresiyePro açık kalmalı.
              </div>
            )}
            <div className="rounded-lg bg-slate-100 p-3 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <div>
                Telefon sayfayı açamazsa Windows güvenlik duvarı engelliyordur:{" "}
                <button
                  type="button"
                  onClick={() =>
                    api
                      .mobileAllowFirewall()
                      .then(() => setFwMsg("İzin verildi. Telefonda sayfayı yenileyin."))
                      .catch((e) => setFwMsg(String(e)))
                  }
                  className="rounded-md bg-blue-600 px-2 py-0.5 font-bold text-white hover:bg-blue-700"
                >
                  Güvenlik duvarına izin ver
                </button>{" "}
                (çıkan pencerede <b>Evet</b>).
              </div>
              {fwMsg && <div className="mt-1 font-semibold text-slate-800 dark:text-slate-100">{fwMsg}</div>}
              <div className="mt-1">QR kod bu dükkânın anahtarıdır; başkasına göstermeyin.</div>
            </div>

            {url && (
              <div className="break-all rounded-lg border border-slate-200 p-2 font-mono text-[11px] text-slate-500 dark:border-slate-700">
                {url}
              </div>
            )}

            {confirmReset ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-red-700">
                  Bağlı tüm telefonların erişimi kesilsin mi?
                </span>
                <button
                  type="button"
                  onClick={() => void reset()}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                >
                  Evet, kes
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold"
                >
                  Vazgeç
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="text-xs font-semibold text-red-600 underline"
              >
                Telefon kaybolduysa: eski bağlantıları iptal et
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
