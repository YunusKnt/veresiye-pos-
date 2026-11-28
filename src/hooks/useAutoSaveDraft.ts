import { useEffect, useRef } from "react";
import { api } from "../lib/api";
import type { DraftFormType } from "../types/domain";

interface UseAutoSaveDraftOptions<T> {
  draftKey: string;
  formType: DraftFormType;
  customerId?: string | null;
  operatorId?: string | null;
  payload: T;
  enabled: boolean;
  debounceMs?: number;
}

/**
 * Auto-persists unsaved form inputs to local SQLite draft_recovery table
 * with <= 300ms debounce (default 250ms) so sudden power loss never loses mid-entry work.
 */
export function useAutoSaveDraft<T>({
  draftKey,
  formType,
  customerId = null,
  operatorId = null,
  payload,
  enabled,
  debounceMs = 250,
}: UseAutoSaveDraftOptions<T>): void {
  const timerRef = useRef<number | null>(null);
  const serialized = JSON.stringify(payload);

  useEffect(() => {
    if (!enabled) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    timerRef.current = window.setTimeout(() => {
      void api.upsertDraft({
        draft_key: draftKey,
        form_type: formType,
        customer_id: customerId,
        payload_json: serialized,
        operator_id: operatorId,
      });
    }, Math.min(debounceMs, 300));

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [draftKey, formType, customerId, operatorId, serialized, enabled, debounceMs]);
}
