import { useState } from "react";
import { KeyRound, X } from "lucide-react";
import { api } from "../lib/api";

interface SecurityModalProps {
  userId: string;
  onClose: () => void;
  onChanged: () => void;
}

const inputCls =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-950";

/** Kilit PIN'ini ve giriş şifresini değiştirme penceresi. */
export function SecurityModal({ userId, onClose, onChanged }: SecurityModalProps) {
  const [curPin, setCurPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [newPin2, setNewPin2] = useState("");
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const digits = (v: string) => v.replace(/\D/g, "").slice(0, 4);

  const run = async (fn: () => Promise<void>, okText: string, reset: () => void) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      reset();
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
      () => api.changePin(userId, curPin, newPin),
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
      () => api.changePassword(userId, curPw, newPw),
      "Şifre değişti.",
      () => {
        setCurPw("");
        setNewPw("");
        setNewPw2("");
      }
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-base font-bold">
            <KeyRound className="h-5 w-5 text-blue-600" /> PIN ve Şifre
          </h3>
          <button type="button" onClick={onClose} aria-label="Kapat" className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        {msg && (
          <div
            className={`mb-3 rounded-lg px-3 py-2 text-sm font-semibold ${
              msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"
            }`}
          >
            {msg.text}
          </div>
        )}

        <form onSubmit={savePin} className="space-y-2">
          <div className="text-sm font-bold">Kilit PIN&apos;i (4 rakam)</div>
          <input className={inputCls} type="password" inputMode="numeric" autoFocus placeholder="Şu anki PIN" value={curPin} onChange={(e) => setCurPin(digits(e.target.value))} />
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} type="password" inputMode="numeric" placeholder="Yeni PIN" value={newPin} onChange={(e) => setNewPin(digits(e.target.value))} />
            <input className={inputCls} type="password" inputMode="numeric" placeholder="Yeni PIN (tekrar)" value={newPin2} onChange={(e) => setNewPin2(digits(e.target.value))} />
          </div>
          <button type="submit" disabled={busy || curPin.length !== 4 || newPin.length !== 4 || newPin2.length !== 4} className="w-full rounded-lg bg-blue-600 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
            PIN&apos;i Değiştir
          </button>
        </form>

        <form onSubmit={savePw} className="mt-5 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          <div className="text-sm font-bold">Giriş şifresi</div>
          <div className="text-xs text-slate-500">PIN unutulursa ya da &quot;Çıkış&quot; yapılırsa bu şifreyle girilir.</div>
          <input className={inputCls} type="password" placeholder="Şu anki şifre" value={curPw} onChange={(e) => setCurPw(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} type="password" placeholder="Yeni şifre (en az 6)" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
            <input className={inputCls} type="password" placeholder="Yeni şifre (tekrar)" value={newPw2} onChange={(e) => setNewPw2(e.target.value)} />
          </div>
          <button type="submit" disabled={busy || !curPw || newPw.length < 6 || !newPw2} className="w-full rounded-lg bg-slate-800 py-2 text-sm font-bold text-white hover:bg-slate-900 disabled:opacity-50 dark:bg-slate-700">
            Şifreyi Değiştir
          </button>
        </form>
      </div>
    </div>
  );
}
