import { useEffect, useMemo, useRef, useState } from "react";
import { formatKurusToTL } from "../lib/format";
import type { CustomerBalance } from "../types/domain";

/** Folds Turkish letters so "huseyin" finds "HÜSEYİN". */
function fold(s: string): string {
  return s
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");
}

interface CustomerPickerProps {
  customers: CustomerBalance[];
  value: string;
  onChange: (customerId: string) => void;
  /** Called after a customer was chosen with Enter/click, e.g. to move focus to the amount box. */
  onPicked?: () => void;
  autoFocus?: boolean;
  accentClass?: string;
}

/**
 * Keyboard-first customer search: type a name, arrows move, Enter picks.
 * Replaces a native <select>, which can only jump by first letter.
 */
export function CustomerPicker({
  customers,
  value,
  onChange,
  onPicked,
  autoFocus,
  accentClass = "focus:border-blue-500",
}: CustomerPickerProps) {
  const selected = customers.find((c) => c.customer_id === value) ?? null;
  const [text, setText] = useState(selected ? selected.full_name : "");
  const [open, setOpen] = useState(Boolean(autoFocus) && !selected);
  const [hi, setHi] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (selected) setText(selected.full_name);
  }, [selected?.customer_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const matches = useMemo(() => {
    const q = fold(text.trim());
    const base =
      !q || (selected && text === selected.full_name)
        ? customers
        : customers.filter((c) =>
            fold(`${c.full_name} ${c.nickname ?? ""} ${c.phone ?? ""}`).includes(q)
          );
    return base.slice(0, 8);
  }, [customers, text, selected]);

  const choose = (c: CustomerBalance) => {
    onChange(c.customer_id);
    setText(c.full_name);
    setOpen(false);
    onPicked?.();
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="text"
        autoFocus={autoFocus}
        autoComplete="off"
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setHi(0);
        }}
        onBlur={() => {
          setOpen(false);
          if (selected) setText(selected.full_name);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setHi((i) => Math.min(i + 1, Math.max(matches.length - 1, 0)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHi((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (open && matches[hi]) {
              choose(matches[hi]);
            } else if (selected) {
              onPicked?.();
            }
          }
        }}
        placeholder="İsim yaz, Enter ile seç"
        className={`w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium focus:outline-none dark:border-slate-700 dark:bg-slate-950 ${accentClass}`}
      />
      {selected && !open && (
        <div className="mt-1 text-xs text-slate-500">
          Güncel bakiye: <strong>{formatKurusToTL(selected.balance_kurus)}</strong>
        </div>
      )}
      {open && (
        <ul
          role="listbox"
          className="absolute left-0 right-0 z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          {matches.length === 0 ? (
            <li className="px-3 py-2 text-sm text-slate-500">Eşleşen müşteri yok</li>
          ) : (
            matches.map((c, idx) => (
              <li
                key={c.customer_id}
                role="option"
                aria-selected={idx === hi}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(c);
                }}
                onMouseEnter={() => setHi(idx)}
                className={`flex cursor-pointer items-center justify-between px-3 py-2 text-sm ${
                  idx === hi ? "bg-blue-50 dark:bg-blue-950/50" : ""
                }`}
              >
                <span className="font-medium">
                  {c.full_name}
                  {c.nickname ? (
                    <span className="ml-1.5 text-xs font-normal text-slate-500">
                      ({c.nickname})
                    </span>
                  ) : null}
                </span>
                <span className="tabular-nums text-xs text-slate-500">
                  {formatKurusToTL(c.balance_kurus)}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
