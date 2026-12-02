import React, { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-shell";
import { ExternalLink, Phone, Search, Upload, UserCheck, X } from "lucide-react";
import {
  loadSavedContacts,
  parseContactsFileText,
  saveContactsToStore,
  type SavedContact,
} from "../lib/contacts";

interface ContactsPickerModalProps {
  customerName?: string;
  onSelectPhone: (phone: string, contactName: string) => void;
  onClose: () => void;
}

export function ContactsPickerModal({
  customerName,
  onSelectPhone,
  onClose,
}: ContactsPickerModalProps) {
  const [contacts, setContacts] = useState<SavedContact[]>(() => loadSavedContacts());
  const [query, setQuery] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts.slice(0, 150);
    return contacts
      .filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q))
      .slice(0, 150);
  }, [contacts, query]);

  const handleOpenGoogleContacts = async () => {
    const url = "https://contacts.google.com/";
    try {
      await open(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseContactsFileText(file.name, text);
    if (parsed.length === 0) {
      setStatusMsg("Dosyada geçerli telefon numarası bulunamadı (.csv veya .vcf seçin).");
      return;
    }
    saveContactsToStore(parsed);
    setContacts(parsed);
    setStatusMsg(`${parsed.length} kişi rehberden yüklendi! Artık tek tıkla numara seçebilirsiniz.`);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-base font-bold">Google Rehberden Telefon Seç</h2>
            <p className="text-xs text-slate-500">
              {customerName
                ? `${customerName} için listeden bir kişiye tıklayın, numarası anında eklensin.`
                : "Listeden bir kişiye tıklayın, numarası anında telefon alanına eklensin."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3 border-b border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/50">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void handleOpenGoogleContacts()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300"
            >
              <ExternalLink className="h-3.5 w-3.5" /> 1. Google Kişiler&apos;i Aç (Dışa Aktar)
            </button>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
              <Upload className="h-3.5 w-3.5" /> 2. Rehber Dosyası Yükle (.csv / .vcf)
              <input
                type="file"
                accept=".csv,.vcf,text/csv,text/vcard"
                onChange={(e) => void handleImportFile(e)}
                className="hidden"
              />
            </label>
          </div>

          <p className="text-[11px] text-slate-500">
            <strong>Tek seferlik kolay kurulum:</strong> Google Kişiler&apos;de sağ üstten{" "}
            <em>Dışa Aktar → Google CSV</em> (veya telefondan <em>.vcf</em>) indirip yukarıdan 1 kez
            yükleyin. Tüm rehberiniz burada hazır bekler, isim uyuşmazlığı olmadan tıklayıp seçersiniz.
          </p>

          {statusMsg && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800">
              {statusMsg}
            </div>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Rehberde ara (${contacts.length} kişi kayıtlı)...`}
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {contacts.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Henüz rehber yüklenmedi. Yukarıdaki <strong>1. Google Kişiler&apos;i Aç</strong> ve{" "}
              <strong>2. Rehber Dosyası Yükle</strong> adımlarıyla 10 saniyede tüm rehberinizi
              getirebilirsiniz.
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              &quot;{query}&quot; ile eşleşen kişi bulunamadı.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectPhone(c.phone, c.name);
                      onClose();
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left transition hover:bg-blue-50 dark:hover:bg-blue-950/40"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                        <UserCheck className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          {c.name}
                        </div>
                        <div className="flex items-center gap-1 text-xs tabular-nums text-slate-500">
                          <Phone className="h-3 w-3" /> {c.phone}
                        </div>
                      </div>
                    </div>
                    <span className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white">
                      Seç
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
