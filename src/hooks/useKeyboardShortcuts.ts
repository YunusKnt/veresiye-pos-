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
 * "+" / "-" (defterde, tutar kutusu boşken) -> Borç / Tahsilat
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

      // Defterde tutar kutusu boşken: "+" = Borç, "-" = Tahsilat (Veresiye 5 alışkanlığı).
      const tgt = e.target as HTMLElement | null;
      const inEmptyDrawerAmount =
        tgt?.dataset?.autofocus === "drawer-amount" && !(tgt as HTMLInputElement).value;
      if (inEmptyDrawerAmount && e.key === "+") {
        e.preventDefault();
        handlers.onQuickDebt();
        return;
      }
      if (inEmptyDrawerAmount && e.key === "-") {
        e.preventDefault();
        handlers.onQuickCollection();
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
