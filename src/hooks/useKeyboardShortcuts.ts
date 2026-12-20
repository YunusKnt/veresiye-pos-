import { useEffect } from "react";

interface ShortcutHandlers {
  onFocusSearch: () => void;
  onQuickDebt: () => void;
  onQuickCollection: () => void;
  onNewCustomer: () => void;
  onReceipt: () => void;
  onExcel: () => void;
  onEscape: () => void;
}

/**
 * Global counter keyboard shortcuts:
 * Ctrl+K -> Instant Search
 * F2/F5  -> Quick Debt (Hızlı Borç Ekle) — F5 Veresiye 5 alışkanlığı
 * F3/F6  -> Quick Collection (Hızlı Tahsilat Al) — F6 Veresiye 5 alışkanlığı
 * F8 / F9 -> Fiş yazdır / Excel (müşteri defterinde CustomerLedgerDrawer, ana ekranda App işler)
 * Backspace (boş alanda) -> Esc gibi geri
 * F5 / Ctrl+R programı yenilemez (yazılan tutar kaybolmasın)
 * F4     -> New Customer (Yeni Müşteri)
 * Esc    -> Close modal / blur
 */
export function useKeyboardShortcuts(handlers: ShortcutHandlers): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handlers.onFocusSearch();
        return;
      }

      // Ctrl+R / Ctrl+Shift+R: tarayıcı yenilemesini engelle (ekrandaki giriş kaybolmasın).
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        return;
      }

      if (e.key === "F2" || e.key === "F5") {
        e.preventDefault();
        handlers.onQuickDebt();
        return;
      }

      if (e.key === "F3" || e.key === "F6") {
        e.preventDefault();
        handlers.onQuickCollection();
        return;
      }

      if (e.key === "F4") {
        e.preventDefault();
        handlers.onNewCustomer();
        return;
      }

      if (e.key === "F8" || e.key === "F9") {
        e.preventDefault();
        if (e.repeat) return; // tuş basılı kalırsa üst üste fiş basma
        if (e.key === "F8") handlers.onReceipt();
        else handlers.onExcel();
        return;
      }

      if (e.key === "Escape") {
        handlers.onEscape();
        return;
      }

      // Veresiye 5 alışkanlığı: yazı yokken Backspace = Esc (pencereyi/defteri kapat).
      if (e.key === "Backspace" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const t = e.target as HTMLElement | null;
        const tag = t?.tagName;
        if (tag === "SELECT") return;
        if (tag === "INPUT" || tag === "TEXTAREA") {
          const el = t as HTMLInputElement;
          if (el.value && el.value.length > 0) return;
        }
        if (t?.isContentEditable) return;
        e.preventDefault();
        handlers.onEscape();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlers]);
}
