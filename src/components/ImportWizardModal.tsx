import React, { useEffect, useMemo, useState } from "react";
import { Download, RotateCcw, Upload, X } from "lucide-react";
import { api } from "../lib/api";
import { formatDateTR, formatKurusToTL } from "../lib/format";
import { downloadSampleImportTemplate } from "../lib/exporter";
import {
  parseImportFile,
  validateImportRows,
  type ParsedImportFile,
  type TargetField,
} from "../lib/importer";
import type {
  CustomerBalance,
  DuplicateStrategy,
  ImportBatchRecord,
  UserSummary,
} from "../types/domain";

interface ImportWizardModalProps {
  shopId: string;
  deviceId: string;
  activeUser: UserSummary;
  existingCustomers: CustomerBalance[];
  onClose: () => void;
  onImported: () => void;
}

const TARGET_FIELD_OPTIONS: Array<{ value: TargetField; label: string }> = [
  { value: "ignore", label: "Yoksay" },
  { value: "full_name", label: "Ad Soyad / Cari Adı" },
  { value: "nickname", label: "Lakap" },
  { value: "phone", label: "Telefon" },
  { value: "address", label: "Adres" },
  { value: "balance", label: "Net Bakiye (₺)" },
  { value: "debt", label: "Borç (₺)" },
  { value: "credit", label: "Alacak / Ödenen (₺)" },
  { value: "note", label: "Not / Açıklama" },
];

export function ImportWizardModal({
  shopId,
  deviceId,
  activeUser,
  existingCustomers,
  onClose,
  onImported,
}: ImportWizardModalProps) {
  const [parsed, setParsed] = useState<ParsedImportFile | null>(null);
  const [mapping, setMapping] = useState<Record<number, TargetField>>({});
  const [dupStrategy, setDupStrategy] = useState<DuplicateStrategy>("merge");
  const [batches, setBatches] = useState<ImportBatchRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadBatches = async () => {
    try {
      const list = await api.listImportBatches(shopId);
      setBatches(list);
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    void loadBatches();
  }, [shopId]);

  const validatedRows = useMemo(() => {
    if (!parsed) return [];
    return validateImportRows(parsed.rawRows, mapping, existingCustomers, {
      lenientPhone: parsed.encoding === "Terkon .exa",
    });
  }, [parsed, mapping, existingCustomers]);

  const validRows = useMemo(
    () => validatedRows.filter((r) => r.errors.length === 0),
    [validatedRows]
  );
  const errorRows = useMemo(
    () => validatedRows.filter((r) => r.errors.length > 0),
    [validatedRows]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setMessage(null);
    try {
      const result = await parseImportFile(file);
      setParsed(result);
      setMapping(result.suggestedMapping);
    } catch (err) {
      setError(`Dosya okunamadı: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleCommit = async () => {
    if (!parsed || validRows.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.commitImportBatch({
        shop_id: shopId,
        source_filename: parsed.filename,
        duplicate_strategy: dupStrategy,
        rows: validRows.map((r) => {
          // Terkon .exa: satırın "Cari ID" sütunundan limit, arşiv durumu ve geçmiş hareketler gelir.
          const idCol = parsed.headers.indexOf("Cari ID");
          const meta =
            idCol >= 0 ? parsed.exaMeta?.[parsed.rawRows[r.rowIndex - 2]?.[idCol] ?? ""] : undefined;
          return {
            full_name: r.full_name,
            nickname: r.nickname || undefined,
            phone: r.phone || undefined,
            address: r.address || undefined,
            note: r.note || undefined,
            balance_kurus: r.balance_kurus,
            credit_limit_kurus: meta?.credit_limit_kurus,
            archived: meta?.archived,
            customer_created_at: meta?.created_at ?? undefined,
            history: meta && meta.history.length > 0 ? meta.history : undefined,
          };
        }),
        actor_user_id: activeUser.id,
        device_id: deviceId,
      });
      setMessage(
        `Aktarım tamamlandı: ${res.created_customers} yeni cari, ${res.merged_customers} birleştirildi, ${res.skipped_rows} atlandı, ${res.ledger_entries_created} defter kaydı işlendi.`
      );
      setParsed(null);
      await loadBatches();
      onImported();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async (batchId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.rollbackImportBatch(shopId, batchId, activeUser.id, deviceId);
      setMessage(`Aktarım geri alındı: ${res.reversed_entries} devir kaydı terslendi.`);
      await loadBatches();
      onImported();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-bold">Eski Programdan Veri Aktar</h2>
            <p className="text-xs text-slate-500">
              .xlsx, .xls, .csv, .tsv ve .json · Otomatik UTF-8 / Windows-1254 Türkçe karakter algılama &amp; tek tık geri alma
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

        <div className="space-y-5 p-5">
          {message && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {message}
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Step 1: Upload or Download Sample */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-950">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">
              <Upload className="h-4 w-4" />
              Dosya Seç (.xlsx, .xls, .csv, .tsv, .json)
              <input
                type="file"
                accept=".xlsx,.xls,.csv,.tsv,.json,.exa"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={downloadSampleImportTemplate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
            >
              <Download className="h-3.5 w-3.5" /> Örnek Şablon İndir (.csv)
            </button>
          </div>

          {/* Step 2: Smart Column Mapper & Preview */}
          {parsed && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <strong>{parsed.filename}</strong> · Kodlama:{" "}
                  <span className="font-semibold text-blue-600">{parsed.encoding}</span> · Ayraç:{" "}
                  <span className="font-semibold">{parsed.delimiter}</span> · {parsed.rawRows.length}{" "}
                  satır
                  {parsed.sourceNote && (
                    <div className="mt-1 font-semibold text-emerald-700 dark:text-emerald-400">
                      {parsed.sourceNote}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold">Mükerrer Müşteri:</span>
                  <select
                    value={dupStrategy}
                    onChange={(e) => setDupStrategy(e.target.value as DuplicateStrategy)}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="merge">Birleştir (Mevcut cariye devir ekle)</option>
                    <option value="skip">Atla</option>
                    <option value="create_new">Yeni Oluştur</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {parsed.headers.map((h, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-200 p-2 text-xs dark:border-slate-800"
                  >
                    <div className="truncate font-semibold text-slate-500" title={h}>
                      {h || `Sütun ${idx + 1}`}
                    </div>
                    <select
                      value={mapping[idx] ?? "ignore"}
                      onChange={(e) =>
                        setMapping((prev) => ({ ...prev, [idx]: e.target.value as TargetField }))
                      }
                      className="mt-1 w-full rounded border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      {TARGET_FIELD_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <div className="max-h-56 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">Satır</th>
                      <th className="p-2">Ad Soyad</th>
                      <th className="p-2">Telefon</th>
                      <th className="p-2 text-right">Devir Bakiyesi</th>
                      <th className="p-2">Durum</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {validatedRows.slice(0, 50).map((r) => (
                      <tr key={r.rowIndex}>
                        <td className="p-2 text-slate-400">#{r.rowIndex}</td>
                        <td className="p-2 font-medium">{r.full_name || "-"}</td>
                        <td className="p-2 tabular-nums">{r.phone || "-"}</td>
                        <td className="p-2 text-right font-semibold tabular-nums">
                          {formatKurusToTL(r.balance_kurus)}
                        </td>
                        <td className="p-2">
                          {r.errors.length > 0 ? (
                            <span className="font-semibold text-rose-600">
                              {r.errors.join(", ")}
                            </span>
                          ) : r.isDuplicate ? (
                            <span className="font-semibold text-amber-700">
                              Mükerrer ({r.duplicateMatchName})
                            </span>
                          ) : (
                            <span className="text-emerald-600">Hazır</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between">
                <div className="text-xs text-slate-500">
                  Geçerli: <strong>{validRows.length}</strong> · Hatalı (atlanacak):{" "}
                  <strong>{errorRows.length}</strong>
                </div>
                <button
                  type="button"
                  disabled={busy || validRows.length === 0}
                  onClick={() => void handleCommit()}
                  className="rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {busy ? "Aktarılıyor..." : `${validRows.length} Kaydı İçe Aktar`}
                </button>
              </div>
            </div>
          )}

          {/* Past Import Batches with 1-Click Rollback */}
          <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
              Geçmiş Aktarımlar &amp; Tek Tık Geri Alma
            </h3>
            {batches.length === 0 ? (
              <p className="text-xs text-slate-400">Henüz toplu aktarım yapılmadı.</p>
            ) : (
              <ul className="space-y-2">
                {batches.map((b) => (
                  <li
                    key={b.id}
                    className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
                  >
                    <div>
                      <span className="font-semibold">{b.source_filename}</span> · {b.row_count}{" "}
                      satır · {formatDateTR(b.created_at)}
                    </div>
                    {b.rolled_back_at ? (
                      <span className="font-semibold text-slate-400">Geri Alındı</span>
                    ) : activeUser.role === "admin" ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRollback(b.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-amber-400 px-2.5 py-1 font-semibold text-amber-800 hover:bg-amber-50 dark:text-amber-300"
                      >
                        <RotateCcw className="h-3 w-3" /> Tek Tık Geri Al
                      </button>
                    ) : (
                      <span className="text-slate-400">Yalnızca Admin geri alabilir</span>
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
