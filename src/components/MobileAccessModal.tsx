import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Lock, Power, ShieldCheck, Smartphone, X } from "lucide-react";
import { api, type MobileAccessInfo } from "../lib/api";

interface MobileAccessModalProps {
  onClose: () => void;
}

/** Telefonun bir kez QR okutarak bağlandığı pencere (Aç/Kapa ve güvenlik kontrolleriyle). */
export function MobileAccessModal({ onClose }: MobileAccessModalProps) {
  const [info, setInfo] = useState<MobileAccessInfo | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [fwMsg, setFwMsg] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);

  const url = info?.enabled ? info.tailscale_url ?? info.lan_url ?? null : null;

  useEffect(() => {
    const load = () => api.mobileAccessInfo().then(setInfo).catch((e) => setError(String(e)));
    load();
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

  const toggleEnabled = async () => {
    if (!info) return;
    setToggling(true);
    setError(null);
    try {
      setInfo(await api.mobileSetEnabled(!info.enabled));
    } catch (e) {
      setError(String(e));
    } finally {
      setToggling(false);
    }
  };

  const toggleAllowLocked = async () => {
    if (!info) return;
    setToggling(true);
    setError(null);
    try {
      setInfo(await api.mobileSetAllowWhenLocked(!info.allow_when_locked));
    } catch (e) {
      setError(String(e));
    } finally {
      setToggling(false);
    }
  };

  const reset = async () => {
    try {
      setInfo(await api.mobileResetToken());
      setConfirmReset(false);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="max-h-[95vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-lg font-bold">
            <Smartphone className="h-5 w-5 text-blue-600" /> Telefondan Bağlan (iPhone / Mobil)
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

        {/* Master On/Off + Lock Policy Bar */}
        {info && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center gap-2.5">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  info.enabled ? "bg-emerald-500" : "bg-slate-400"
                }`}
              />
              <div>
                <div className="text-xs font-extrabold">
                  Telefon Erişimi: {info.enabled ? "AÇIK" : "KAPALI"}
                </div>
                <div className="text-[11px] text-slate-500">
                  {info.enabled
                    ? "Eşleştirilmiş telefonunuz bu bilgisayara bağlanabilir."
                    : "Güvenlik için kapalı. Kullanmak için sağdaki düğmeyle açın."}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={toggling}
              onClick={() => void toggleEnabled()}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white transition disabled:opacity-50 ${
                info.enabled
                  ? "bg-rose-600 hover:bg-rose-700"
                  : "bg-emerald-600 hover:bg-emerald-700"
              }`}
            >
              <Power className="h-3.5 w-3.5" />
              {info.enabled ? "Erişimi Kapat" : "Telefon Erişimini Aç"}
            </button>
          </div>
        )}

        {info && !info.enabled ? (
          <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-700">
            <ShieldCheck className="mx-auto mb-2 h-8 w-8 text-emerald-600" />
            Telefondan erişim şu an kapalı — bilgisayar dış ağ bağlantısı kabul etmiyor.
            <br />
            iPhone&apos;dan borç/tahsilat girmek istediğinizde yukarıdaki{" "}
            <strong>Telefon Erişimini Aç</strong> düğmesine basmanız yeterlidir.
          </div>
        ) : (
          <div className="flex flex-col gap-5 sm:flex-row">
            <div className="flex shrink-0 flex-col items-center">
              {qr ? (
                <img
                  src={qr}
                  alt="Telefon bağlantı QR kodu"
                  className="h-56 w-56 rounded-xl border border-slate-200"
                />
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
                {info?.tailscale_url
                  ? "Her yerden çalışır (Tailscale)"
                  : "Sadece dükkân Wi-Fi'sinde çalışır"}
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-3 text-sm">
              <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed">
                <li>iPhone kamerasını QR koda tutun, çıkan bağlantıya dokunun.</li>
                <li>
                  Açılan sayfada alttaki <b>Paylaş</b> düğmesi → <b>Ana Ekrana Ekle</b>. Artık
                  uygulama gibi açılır.
                </li>
                <li>
                  Telefondan yazılan borç ve tahsilatlar bu bilgisayardaki deftere anında işlenir.
                </li>
              </ol>

              {!info?.tailscale_url && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <b>Dükkân dışından da güvenli girmek için:</b> Tailscale&apos;i (ücretsiz, uçtan
                  uca şifreli) hem bu bilgisayara hem iPhone&apos;a kurup <b>aynı hesapla</b> giriş
                  yapın. QR kod otomatik güncellenir.
                </div>
              )}

              {info && (
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-700">
                  <input
                    type="checkbox"
                    checked={info.allow_when_locked}
                    disabled={toggling}
                    onChange={() => void toggleAllowLocked()}
                    className="rounded border-slate-300"
                  />
                  <Lock className="h-3.5 w-3.5 text-slate-500" />
                  <span>Bilgisayar kilitliyken (PIN ekranındayken) telefondan erişime izin ver</span>
                </label>
              )}

              <div className="rounded-lg bg-slate-100 p-3 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <div>
                  Telefon sayfayı açamazsa yalnızca <b>Özel (Private)</b> ağlar için güvenlik duvarı
                  izni verin:{" "}
                  <button
                    type="button"
                    onClick={() =>
                      api
                        .mobileAllowFirewall()
                        .then(() => setFwMsg("Özel ağ izni verildi. Telefonda sayfayı yenileyin."))
                        .catch((e) => setFwMsg(String(e)))
                    }
                    className="rounded-md bg-blue-600 px-2 py-0.5 font-bold text-white hover:bg-blue-700"
                  >
                    Güvenlik duvarına izin ver
                  </button>
                </div>
                {fwMsg && (
                  <div className="mt-1 font-semibold text-slate-800 dark:text-slate-100">{fwMsg}</div>
                )}
                <div className="mt-1">QR kod bu dükkânın gizli anahtarıdır; başkasına göstermeyin.</div>
              </div>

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
        )}
      </div>
    </div>
  );
}
