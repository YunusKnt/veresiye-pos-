import { useEffect, useState } from "react";
import { Building2, KeyRound, LayoutPanelLeft, LayoutPanelTop, ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";
import type { ShopSettings, UserSummary } from "../types/domain";

export type AppLayoutMode = "sidebar" | "topbar";

interface SecurityModalProps {
  shopId: string;
  activeUser: UserSummary;
  shopSettings: ShopSettings | null;
  layoutMode: AppLayoutMode;
  onLayoutModeChange: (mode: AppLayoutMode) => void;
  initialTab?: "security" | "shop";
  onClose: () => void;
  onChanged: () => void;
  onShopSettingsSaved: (saved: ShopSettings) => void;
}

const inputCls =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-950";

/** Kilit PIN'i, giriş şifresi ve İşletme / Fiş Bilgileri yönetim penceresi. */
export function SecurityModal({
  shopId,
  activeUser,
  shopSettings,
  layoutMode,
  onLayoutModeChange,
  initialTab = "security",
  onClose,
  onChanged,
  onShopSettingsSaved,
}: SecurityModalProps) {
  const [tab, setTab] = useState<"security" | "shop">(initialTab);
  const [curPin, setCurPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [newPin2, setNewPin2] = useState("");
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");

  // Shop settings fields
  const [shopName, setShopName] = useState(shopSettings?.shop_name ?? "");
  const [shopNameAr, setShopNameAr] = useState(shopSettings?.shop_name_ar ?? "");
  const [phone, setPhone] = useState(shopSettings?.phone ?? "");
  const [address, setAddress] = useState(shopSettings?.address ?? "");
  const [receiptFooter, setReceiptFooter] = useState(
    shopSettings?.receipt_footer ?? "Bilgi fişidir, mali değeri yoktur."
  );

  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (shopSettings) {
      setShopName(shopSettings.shop_name);
      setShopNameAr(shopSettings.shop_name_ar);
      setPhone(shopSettings.phone);
      setAddress(shopSettings.address);
      setReceiptFooter(shopSettings.receipt_footer);
    }
  }, [shopSettings]);

  const digits = (v: string) => v.replace(/\D/g, "").slice(0, 4);

  const run = async (fn: () => Promise<void>, okText: string, reset?: () => void) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      reset?.();
      setMsg({ ok: true, text: okText });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const savePin = (e: React.FormEvent) => {
    e.preventDefault();
    if (newPin !== newPin2) return setMsg({ ok: false, text: "Yeni PIN'ler aynı değil." });
    void run(
      () => api.changePin(activeUser.id, curPin, newPin),
      "PIN değişti. Kilidi artık yeni PIN açar.",
      () => {
        setCurPin("");
        setNewPin("");
        setNewPin2("");
      }
    );
  };

  const savePw = (e: React.FormEvent) => {
    e.preventDefault();
    if (newPw !== newPw2) return setMsg({ ok: false, text: "Yeni şifreler aynı değil." });
    void run(
      () => api.changePassword(activeUser.id, curPw, newPw),
      "Giriş şifresi güncellendi.",
      () => {
        setCurPw("");
        setNewPw("");
        setNewPw2("");
      }
    );
  };

  const saveShop = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const saved = await api.updateShopSettings({
        shop_id: shopId,
        actor_user_id: activeUser.id,
        shop_name: shopName.trim(),
        shop_name_ar: shopNameAr.trim(),
        phone: phone.trim(),
        address: address.trim(),
        receipt_footer: receiptFooter.trim(),
      });
      onShopSettingsSaved(saved);
    }, "İşletme ve fiş bilgileri kaydedildi.");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <h3 className="flex items-center gap-2 text-base font-extrabold">
            <ShieldCheck className="h-5 w-5 text-blue-600" /> Ayarlar &amp; Güvenlik
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2.5 dark:border-slate-800 dark:bg-slate-950/50">
          <button
            type="button"
            onClick={() => {
              setTab("security");
              setMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
              tab === "security"
                ? "bg-blue-600 text-white"
                : "text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" /> PIN &amp; Şifre
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("shop");
              setMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
              tab === "shop"
                ? "bg-blue-600 text-white"
                : "text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800"
            }`}
          >
            <Building2 className="h-3.5 w-3.5" /> İşletme, Fiş &amp; Görünüm
          </button>
        </div>

        <div className="max-h-[75vh] overflow-y-auto p-5">
          {msg && (
            <div
              className={`mb-4 rounded-lg px-3 py-2 text-xs font-semibold ${
                msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"
              }`}
            >
              {msg.text}
            </div>
          )}

          {tab === "security" ? (
            <>
              <form onSubmit={savePin} className="space-y-2">
                <div className="text-sm font-bold">Kilit PIN&apos;i (4 rakam)</div>
                <input
                  className={inputCls}
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  placeholder="Şu anki PIN"
                  value={curPin}
                  onChange={(e) => setCurPin(digits(e.target.value))}
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    className={inputCls}
                    type="password"
                    inputMode="numeric"
                    placeholder="Yeni PIN"
                    value={newPin}
                    onChange={(e) => setNewPin(digits(e.target.value))}
                  />
                  <input
                    className={inputCls}
                    type="password"
                    inputMode="numeric"
                    placeholder="Yeni PIN (tekrar)"
                    value={newPin2}
                    onChange={(e) => setNewPin2(digits(e.target.value))}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || curPin.length !== 4 || newPin.length !== 4 || newPin2.length !== 4}
                  className="w-full rounded-lg bg-blue-600 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  PIN&apos;i Değiştir
                </button>
              </form>

              <form
                onSubmit={savePw}
                className="mt-5 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800"
              >
                <div className="text-sm font-bold">Giriş şifresi</div>
                <div className="text-xs text-slate-500">
                  5 hatalı denemede otomatik geçici kilitleme koruması aktiftir.
                </div>
                <input
                  className={inputCls}
                  type="password"
                  placeholder="Şu anki şifre"
                  value={curPw}
                  onChange={(e) => setCurPw(e.target.value)}
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    className={inputCls}
                    type="password"
                    placeholder="Yeni şifre (en az 6)"
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                  />
                  <input
                    className={inputCls}
                    type="password"
                    placeholder="Yeni şifre (tekrar)"
                    value={newPw2}
                    onChange={(e) => setNewPw2(e.target.value)}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !curPw || newPw.length < 6 || !newPw2}
                  className="w-full rounded-lg bg-slate-800 py-2 text-sm font-bold text-white hover:bg-slate-900 disabled:opacity-50 dark:bg-slate-700"
                >
                  Şifreyi Değiştir
                </button>
              </form>
            </>
          ) : (
            <div className="space-y-4">
              {/* Instant 1-Click Menu Layout Switcher (Modern Sidebar vs Classic Top Bar) */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="mb-2 text-xs font-bold text-slate-700 dark:text-slate-200">
                  Menü Yerleşimi (Anında Değişir)
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onLayoutModeChange("sidebar")}
                    className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2.5 text-left text-xs font-bold transition ${
                      layoutMode === "sidebar"
                        ? "border-blue-600 bg-blue-50 text-blue-900 dark:bg-blue-950/50 dark:text-blue-200"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <LayoutPanelLeft className="h-4 w-4 shrink-0 text-blue-600" />
                    <div>
                      <div>Modern Sol Menü</div>
                      <div className="text-[10px] font-normal text-slate-500">Ferah kenar çubuğu</div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onLayoutModeChange("topbar")}
                    className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2.5 text-left text-xs font-bold transition ${
                      layoutMode === "topbar"
                        ? "border-blue-600 bg-blue-50 text-blue-900 dark:bg-blue-950/50 dark:text-blue-200"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <LayoutPanelTop className="h-4 w-4 shrink-0 text-blue-600" />
                    <div>
                      <div>Klasik Üst Menü</div>
                      <div className="text-[10px] font-normal text-slate-500">Eski üst çubuk düzeni</div>
                    </div>
                  </button>
                </div>
              </div>

              <form onSubmit={saveShop} className="space-y-3">
              {activeUser.role !== "admin" && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-800">
                  İşletme bilgilerini yalnızca İşletme Sahibi (Admin) değiştirebilir.
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600 dark:text-slate-300">
                  İşletme / Dükkan Adı (Türkçe)
                </label>
                <input
                  className={inputCls}
                  required
                  disabled={activeUser.role !== "admin"}
                  value={shopName}
                  onChange={(e) => setShopName(e.target.value)}
                  placeholder="Örn: Mahalle Bakkalı"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600 dark:text-slate-300">
                  Arapça PDF Ekstre Başlığı (İsteğe Bağlı)
                </label>
                <input
                  className={inputCls}
                  dir="rtl"
                  disabled={activeUser.role !== "admin"}
                  value={shopNameAr}
                  onChange={(e) => setShopNameAr(e.target.value)}
                  placeholder="Boş bırakılırsa yukarıdaki dükkan adı kullanılır"
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600 dark:text-slate-300">
                    Telefon
                  </label>
                  <input
                    className={inputCls}
                    disabled={activeUser.role !== "admin"}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="05XX XXX XX XX"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600 dark:text-slate-300">
                    Adres
                  </label>
                  <input
                    className={inputCls}
                    disabled={activeUser.role !== "admin"}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Mahalle / Cadde"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600 dark:text-slate-300">
                  80mm Fiş Alt Notu
                </label>
                <input
                  className={inputCls}
                  disabled={activeUser.role !== "admin"}
                  value={receiptFooter}
                  onChange={(e) => setReceiptFooter(e.target.value)}
                  placeholder="Bilgi fişidir, mali değeri yoktur."
                />
              </div>
              {activeUser.role === "admin" && (
                <button
                  type="submit"
                  disabled={busy || !shopName.trim()}
                  className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {busy ? "Kaydediliyor..." : "İşletme Bilgilerini Kaydet"}
                </button>
              )}
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
