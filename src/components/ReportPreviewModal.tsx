import { useEffect, useState } from "react";
import {
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  saveReportDocumentAsPdf,
  type ReportDocumentPayload,
} from "../lib/printer";
import type { AppNotifyFn } from "../types/domain";

interface ReportPreviewModalProps {
  document: ReportDocumentPayload;
  onExportExcel?: () => Promise<string | void>;
  onNotify: AppNotifyFn;
  onClose: () => void;
}

/**
 * NakliyePro tarzı anında uygulama içi rapor & ekstre önizleme penceresi:
 * Raporu anında canlı görüntüler, tek tıkla PDF indirir, anında açar veya Excel'e aktarır.
 */
export function ReportPreviewModal({
  document: doc,
  onExportExcel,
  onNotify,
  onClose,
}: ReportPreviewModalProps) {
  const [savingPdf, setSavingPdf] = useState(false);
  const [savingExcel, setSavingExcel] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const handleSavePdf = async (openImmediately: boolean) => {
    setSavingPdf(true);
    try {
      const path = await saveReportDocumentAsPdf(doc, openImmediately);
      setSavedPath(path);
      onNotify(
        openImmediately
          ? `PDF kaydedildi ve açılıyor: ${doc.title}`
          : `PDF İndirilenler klasörüne kaydedildi: ${doc.title}`,
        "success",
        path
      );
    } catch (err) {
      onNotify(`PDF oluşturulamadı: ${String(err)}`, "error");
    } finally {
      setSavingPdf(false);
    }
  };

  const handleExcel = async () => {
    if (!onExportExcel) return;
    setSavingExcel(true);
    try {
      const path = await onExportExcel();
      if (typeof path === "string") {
        onNotify(`Excel raporu kaydedildi: ${doc.title}`, "success", path);
      }
    } catch (err) {
      onNotify(`Excel oluşturulamadı: ${String(err)}`, "error");
    } finally {
      setSavingExcel(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
      <div className="flex h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Executive Preview Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-slate-900 via-blue-950 to-blue-800 px-5 py-3.5 text-white">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15">
              <FileText className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-extrabold tracking-tight">{doc.title}</h3>
              <p className="text-[11px] text-blue-200">
                Canlı Rapor Önizlemesi — Tek tıkla PDF indirebilir veya anında açabilirsiniz
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={savingPdf}
              onClick={() => void handleSavePdf(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-600 disabled:opacity-60"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {savingPdf ? "Hazırlanıyor..." : "PDF İndir ve Aç"}
            </button>

            <button
              type="button"
              disabled={savingPdf}
              onClick={() => void handleSavePdf(false)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-xs font-bold text-white hover:bg-white/25 disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5" /> PDF Kaydet
            </button>

            {onExportExcel && (
              <button
                type="button"
                disabled={savingExcel}
                onClick={() => void handleExcel()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-xs font-bold text-white hover:bg-white/25 disabled:opacity-60"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-300" />
                {savingExcel ? "Hazırlanıyor..." : "Excel İndir"}
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                savedPath ? void api.showInFolder(savedPath) : void api.openPdfFolder()
              }
              title="PDF klasörünü aç"
              className="inline-flex items-center gap-1 rounded-xl bg-white/10 px-2.5 py-2 text-xs font-semibold text-white hover:bg-white/20"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="rounded-xl p-2 text-white/80 hover:bg-white/15 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Live A4 Paper Preview Surface */}
        <div className="flex-1 overflow-auto bg-slate-200/80 p-4 dark:bg-slate-950">
          <div className="mx-auto h-full max-w-[880px] overflow-hidden rounded-xl bg-white shadow-xl ring-1 ring-slate-300">
            <iframe
              title={doc.title}
              srcDoc={doc.html}
              sandbox="allow-same-origin"
              className="h-full min-h-[70vh] w-full border-0 bg-white"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
