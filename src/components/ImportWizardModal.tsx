import React, { useEffect, useMemo, useState } from "react";
import { Database, Download, RotateCcw, Upload, X } from "lucide-react";
import { api, type ExaImportMode, type ExaPreviewResult } from "../lib/api";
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

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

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

  // Native EXABilisim / Terkon Veresiye 5 (.exa) state
  const [exaPreview, setExaPreview] = useState<ExaPreviewResult | null>(null);
  const [exaBase64, setExaBase64] = useState<string>("");
  const [exaMode, setExaMode] = useState<ExaImportMode>("full_history");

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
    return validateImportRows(parsed.rawRows, mapping, existingCustomers);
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
    setParsed(null);
    setExaPreview(null);
    setExaBase64("");

    if (file.name.toLowerCase().endsWith(".exa")) {
      setBusy(true);
      try {
        const buf = await file.arrayBuffer();
        const b64 = arrayBufferToBase64(buf);
        const preview = await api.previewExaBackup(file.name, b64);
        setExaBase64(b64);
        setExaPreview(preview);
      } catch (err) {
        setError(`EXA yedeği okunamadı: ${String(err)}`);
      } finally {
        setBusy(false);
      }
      return;
    }

    try {
      const result = await parseImportFile(file);
      setParsed(result);
      setMapping(result.suggestedMapping);
    } catch (err) {
      setError(`Dosya okunamadı: ${String(err)}`);
    }
  };

  const handleCommitExa = async () => {
    if (!exaPreview || !exaBase64) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.importExaBackup({
        shop_id: shopId,
        filename: exaPreview.filename,
        file_base64: exaBase64,
        import_mode: exaMode,
        duplicate_strategy: dupStrategy,
        actor_user_id: activeUser.id,
        device_id: deviceId,
      });
      setMessage(
        `EXA aktarımı tamamlandı (${res.shop_name_detected || exaPreview.filename}): ${res.created_customers} yeni müşteri, ${res.merged_customers} birleştirildi, ${res.ledger_entries_created.toLocaleString("tr-TR")} hareket kaydı işlendi. Toplam bakiye: ${formatKurusToTL(res.total_receivable_kurus)}.`
      );
      setExaPreview(null);
      setExaBase64("");
      await api.safeFlushAndBackup().catch(() => {});
      await loadBatches();
      onImported();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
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
        rows: validRows.map((r) => ({
          full_name: r.full_name,
          nickname: r.nickname || undefined,
          phone: r.phone || undefined,
          address: r.address || undefined,
          note: r.note || undefined,
          balance_kurus: r.balance_kurus,
        })),
        actor_user_id: activeUser.id,
        device_id: deviceId,
      });
      setMessage(
        `Aktarım tamamlandı: ${res.created_customers} yeni cari, ${res.merged_customers} birleştirildi, ${res.skipped_rows} atlandı, ${res.ledger_entries_created} devir bakiyesi işlendi.`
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
      setMessage(`Aktarım geri alındı: ${res.reversed_entries} kayıt terslendi.`);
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
              <strong>.exa (Terkon Veresiye 5 Yedeği)</strong>, .xlsx, .xls, .csv, .tsv ve .json · Otomatik Windows-1254 Türkçe karakter çözümleme &amp; tek tık geri alma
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

          {/* Step 1: Upload (.exa or Excel/CSV/JSON) or Download Sample */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-950">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">
              <Upload className="h-4 w-4" />
              {busy ? "Dosya Çözümleniyor..." : "Dosya Seç (.exa, .xlsx, .xls, .csv, .tsv, .json)"}
              <input
                type="file"
                accept=".exa,.xlsx,.xls,.csv,.tsv,.json"
                onChange={(e) => void handleFileChange(e)}
                disabled={busy}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={async () => {
                try {
                  const savedPath = await downloadSampleImportTemplate();
                  setMessage(`Örnek şablon İndirilenler klasörüne kaydedildi: ${savedPath}`);
                  await api.showInFolder(savedPath);
                } catch (err) {
                  setError(`Şablon kaydedilemedi: ${String(err)}`);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
            >
              <Download className="h-3.5 w-3.5" /> Örnek Şablon İndir (.csv)
            </button>
          </div>

          {/* Native EXA Backup Preview & 1-Click Import */}
          {exaPreview && (
            <div className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 dark:border-emerald-900 dark:bg-emerald-950/20">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="h-5 w-5 text-emerald-600" />
                  <div>
                    <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {exaPreview.shop_name || "Veresiye 5 Yedeği"} — {exaPreview.filename}
                    </div>
                    <div className="text-xs text-slate-500">
                      Kaynak: {exaPreview.program_name} · Yedek Tarihi: {exaPreview.backup_date}{" "}
                      {exaPreview.backup_time} · Kodlama: Windows-1254 → UTF-8 (Temiz Türkçe)
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500">Toplam Müşteri</div>
                  <div className="text-lg font-bold tabular-nums">{exaPreview.customer_count}</div>
                  <div className="text-[11px] text-slate-400">
                    {exaPreview.debtor_count} borçlu
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500">Geçmiş İşlem</div>
                  <div className="text-lg font-bold tabular-nums">
                    {exaPreview.transaction_count.toLocaleString("tr-TR")}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {exaPreview.date_min} → {exaPreview.date_max}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500">Toplam Alacak</div>
                  <div className="text-lg font-bold text-rose-600 tabular-nums">
                    {formatKurusToTL(exaPreview.total_receivable_kurus)}
                  </div>
                  <div className="text-[11px] text-slate-400">Kuruşu kuruşuna eşleşti</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500">Temizlenen Boş Kayıt</div>
                  <div className="text-lg font-bold tabular-nums">
                    {exaPreview.skipped_ghost_customers + exaPreview.skipped_orphan_or_zero_tx}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {exaPreview.skipped_ghost_customers} isimsiz cari,{" "}
                    {exaPreview.skipped_orphan_or_zero_tx} boş/yetim
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">Aktarım Modu:</span>
                  <select
                    value={exaMode}
                    onChange={(e) => setExaMode(e.target.value as ExaImportMode)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="full_history">
                      Tüm Geçmiş İşlemler + Tarihler ({exaPreview.transaction_count.toLocaleString("tr-TR")} hareket — Önerilen)
                    </option>
                    <option value="balances_only">
                      Yalnızca Güncel Net Bakiye ({exaPreview.customer_count} devir satırı)
                    </option>
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <span className="font-semibold">Mükerrer Müşteri:</span>
                  <select
                    value={dupStrategy}
                    onChange={(e) => setDupStrategy(e.target.value as DuplicateStrategy)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="merge">Birleştir</option>
                    <option value="skip">Atla</option>
                    <option value="create_new">Yeni Oluştur</option>
                  </select>
                </div>
              </div>

              <div className="max-h-56 overflow-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">Müşteri Adı</th>
                      <th className="p-2">Telefon</th>
                      <th className="p-2 text-right">Hareket</th>
                      <th className="p-2">Son İşlem</th>
                      <th className="p-2 text-right">Güncel Bakiye</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {exaPreview.sample_customers.map((c, idx) => (
                      <tr key={idx}>
                        <td className="p-2 font-medium">{c.full_name}</td>
                        <td className="p-2 tabular-nums">{c.phone || "-"}</td>
                        <td className="p-2 text-right tabular-nums">{c.tx_count}</td>
                        <td className="p-2 tabular-nums">{c.last_tx_date || "-"}</td>
                        <td className="p-2 text-right font-semibold tabular-nums">
                          {formatKurusToTL(c.balance_kurus)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setExaPreview(null);
                    setExaBase64("");
                  }}
                  className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700"
                >
                  Vazgeç
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCommitExa()}
                  className="rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {busy
                    ? "Aktarılıyor (Lütfen Bekleyin)..."
                    : `${exaPreview.customer_count} Müşteriyi İçe Aktar`}
                </button>
              </div>
            </div>
          )}

          {/* Step 2: Smart Column Mapper & Preview (Excel / CSV / JSON) */}
          {parsed && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <strong>{parsed.filename}</strong> · Kodlama:{" "}
                  <span className="font-semibold text-blue-600">{parsed.encoding}</span> · Ayraç:{" "}
                  <span className="font-semibold">{parsed.delimiter}</span> · {parsed.rawRows.length}{" "}
                  satır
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
                      <span className="font-semibold">{b.source_filename}</span> ·{" "}
                      {b.row_count.toLocaleString("tr-TR")} satır · {formatDateTR(b.created_at)}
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
