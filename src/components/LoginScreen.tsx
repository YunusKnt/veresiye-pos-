import React, { useEffect, useState } from "react";
import { KeyRound, Lock, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import type { AuthSessionView, UserSummary } from "../types/domain";

interface LoginScreenProps {
  shopName: string;
  users: UserSummary[];
  onAuthenticated: (session: AuthSessionView) => void;
}

export function LoginScreen({ shopName, users, onAuthenticated }: LoginScreenProps) {
  const [mode, setMode] = useState<"pin" | "password">(users.length > 0 ? "pin" : "password");
  const [selectedUserId, setSelectedUserId] = useState<string>(users[0]?.id ?? "");
  const [pin, setPin] = useState("");
  const [emailOrPhone, setEmailOrPhone] = useState("admin@local");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // İlk kurulum PIN'i / şifresi yalnızca hâlâ değiştirilmemişse gösterilir.
  const [pinIsDefault, setPinIsDefault] = useState(false);
  const [passwordIsDefault, setPasswordIsDefault] = useState(false);
  useEffect(() => {
    if (!selectedUserId) return;
    api.isDefaultPin(selectedUserId).then(setPinIsDefault).catch(() => setPinIsDefault(false));
  }, [selectedUserId]);
  useEffect(() => {
    api.anyDefaultPassword().then(setPasswordIsDefault).catch(() => setPasswordIsDefault(false));
  }, []);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUserId) return;
    setError(null);
    setLoading(true);
    try {
      const session = await api.unlockWithPin({ user_id: selectedUserId, pin });
      onAuthenticated(session);
    } catch (err) {
      setError(String(err));
      setPin("");
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await api.loginWithPassword({
        email_or_phone: emailOrPhone.trim(),
        password,
      });
      onAuthenticated(session);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4 dark:bg-slate-950">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-5 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 text-xl font-black text-white">
            V
          </div>
          <h1 className="text-xl font-bold">{shopName}</h1>
          <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" />
            Çevrimdışı Giriş &amp; Şifreli Yerel Oturum Hazır
          </p>
        </div>

        <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => {
              setMode("pin");
              setError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold ${
              mode === "pin"
                ? "bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" /> 4 Haneli Kasa PIN
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("password");
              setError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold ${
              mode === "password"
                ? "bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            <Lock className="h-3.5 w-3.5" /> E-posta / Telefon
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
            {error}
          </div>
        )}

        {mode === "pin" ? (
          <form onSubmit={(e) => void handlePinSubmit(e)} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                Kasa Kullanıcısı
              </label>
              <select
                value={selectedUserId}
                onChange={(e) => setSelectedUserId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium dark:border-slate-700 dark:bg-slate-950"
              >
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} ({u.role === "admin" ? "İşletme Sahibi" : "Kasiyer"})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                4 Haneli PIN{pinIsDefault ? " (İlk kurulum varsayılanı: 1234)" : ""}
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                autoFocus
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder="••••"
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-center text-2xl font-bold tracking-[0.6em] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <button
              type="submit"
              disabled={loading || pin.length !== 4}
              className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {loading ? "Doğrulanıyor..." : "Kasa Ekranını Aç"}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                E-posta veya Telefon
              </label>
              <input
                type="text"
                autoFocus
                value={emailOrPhone}
                onChange={(e) => setEmailOrPhone(e.target.value)}
                placeholder="admin@local"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                Şifre{passwordIsDefault ? " (İlk kurulum varsayılanı: admin123)" : ""}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <button
              type="submit"
              disabled={loading || !emailOrPhone.trim() || !password}
              className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {loading ? "Giriş Yapılıyor..." : "Giriş Yap"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
