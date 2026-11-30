import { useEffect } from "react";

interface ShortcutHandlers {
  onFocusSearch: () => void;
  onQuickDebt: () => void;
  onQuickCollection: () => void;
  onNewCustomer: () => void;
  onEscape: () => void;
}

/**
 * Global counter keyboard shortcuts:
 * Ctrl+K -> Instant Search
 * F2/F5  -> Quick Debt (Hızlı Borç Ekle; F5 as in Veresiye 5)
 * F3/F6  -> Quick Collection (Hızlı Tahsilat Al; F6 as in Veresiye 5)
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

      if (e.key === "Escape") {
        handlers.onEscape();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlers]);
}
