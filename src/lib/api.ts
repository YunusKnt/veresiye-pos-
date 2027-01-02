import { invoke } from "@tauri-apps/api/core";
import type {
  AuthSessionView,
  CommitImportResult,
  CustomerBalance,
  CustomerFilter,
  CustomerStatus,
  DashboardSummary,
  DbHealthStatus,
  DraftFormType,
  DraftRecord,
  DuplicateStrategy,
  ImportBatchRecord,
  LedgerEntryRecord,
  LedgerItemInput,
  PaymentMethod,
  PeriodReport,
  ReportArchiveItem,
  RollbackImportResult,
  SessionContext,
  ShopSettings,
  SyncRunResult,
  SyncStatusInfo,
  UserSummary,
} from "../types/domain";

export interface ExaCustomerMeta {
  full_name: string;
  phone?: string;
  balance_kurus: number;
  [key: string]: unknown;
}

export interface BackupFileInfo {
  filename: string;
  path: string;
  size_bytes: number;
  modified_at?: string;
}

export interface BackupSettings {
  local_backup_dir: string;
  mirror_backup_dir: string;
  owner_whatsapp_phone: string;
  last_tx_backup_at: string | null;
  last_mirror_at: string | null;
  last_mirror_error: string | null;
}


export interface ExaPreviewCustomer {
  full_name: string;
  phone: string;
  balance_kurus: number;
  tx_count: number;
  last_tx_date: string;
}

export interface ExaPreviewResult {
  filename: string;
  program_name: string;
  shop_name: string;
  backup_date: string;
  backup_time: string;
  customer_count: number;
  debtor_count: number;
  transaction_count: number;
  total_receivable_kurus: number;
  skipped_ghost_customers: number;
  skipped_orphan_or_zero_tx: number;
  date_min: string;
  date_max: string;
  sample_customers: ExaPreviewCustomer[];
}

export type ExaImportMode = "full_history" | "balances_only";

export interface ExaImportResult {
  batch: ImportBatchRecord;
  shop_name_detected: string;
  created_customers: number;
  merged_customers: number;
  skipped_customers: number;
  ledger_entries_created: number;
  total_receivable_kurus: number;
}

export interface PrinterInfo {
  name: string;
  is_default: boolean;
}

export interface MobileAccessInfo {
  running: boolean;
  enabled: boolean;
  allow_when_locked: boolean;
  error: string | null;
  port: number;
  token: string;
  tailscale_url: string | null;
  lan_url: string | null;
}

export interface ReceiptLine {
  kind: "center" | "row" | "rule";
  left?: string;
  right?: string;
  /** Punto */
  size?: number;
  bold?: boolean;
}

export const api = {
  getDbHealth: () => invoke<DbHealthStatus>("get_db_health"),
  getSessionContext: () => invoke<SessionContext>("get_session_context"),

  // Auth
  restoreCachedSession: () => invoke<AuthSessionView | null>("restore_cached_session"),
  loginWithPassword: (input: { email_or_phone: string; password: string }) =>
    invoke<AuthSessionView>("login_with_password", { input }),
  isDefaultPin: (userId: string) => invoke<boolean>("is_default_pin", { userId }),
  changePin: (userId: string, currentPin: string, newPin: string) =>
    invoke<void>("change_pin", { userId, currentPin, newPin }),
  anyDefaultPassword: () => invoke<boolean>("any_default_password"),
  changePassword: (userId: string, currentPassword: string, newPassword: string) =>
    invoke<void>("change_password", { userId, currentPassword, newPassword }),
  unlockWithPin: (input: { user_id: string; pin: string }) =>
    invoke<AuthSessionView>("unlock_with_pin", { input }),
  logout: () => invoke<void>("logout"),
  setDesktopLockState: (unlocked: boolean) =>
    invoke<void>("set_desktop_lock_state", { unlocked }),
  createCashierUser: (input: {
    admin_user_id: string;
    shop_id: string;
    full_name: string;
    email_or_phone: string;
    password: string;
    pin: string;
  }) => invoke<UserSummary>("create_cashier_user", { input }),

  // Cloud Sync
  configureCloudSync: (input: {
    shop_id: string;
    supabase_url: string;
    supabase_anon_key: string;
  }) => invoke<SyncStatusInfo>("configure_cloud_sync", { input }),
  getSyncStatus: (shopId: string) => invoke<SyncStatusInfo>("get_sync_status", { shopId }),
  syncNow: (shopId: string) => invoke<SyncRunResult>("sync_now", { shopId }),

  // Backup & Google Drive Mirror Settings
  getBackupSettings: () => invoke<BackupSettings>("get_backup_settings"),
  saveBackupSettings: (mirrorBackupDir: string, ownerWhatsappPhone: string) =>
    invoke<BackupSettings>("save_backup_settings", {
      mirrorBackupDir,
      ownerWhatsappPhone,
    }),

  // Migration & Reports
  previewExaBackup: (filename: string, fileBase64: string) =>
    invoke<ExaPreviewResult>("preview_exa_backup", { filename, fileBase64 }),

  importExaBackup: (input: {
    shop_id: string;
    filename: string;
    file_base64: string;
    import_mode: ExaImportMode;
    duplicate_strategy: DuplicateStrategy;
    actor_user_id: string;
    device_id: string;
  }) => invoke<ExaImportResult>("import_exa_backup", { input }),

  commitImportBatch: (input: {
    shop_id: string;
    source_filename: string;
    duplicate_strategy: DuplicateStrategy;
    rows: Array<{
      full_name: string;
      nickname?: string;
      phone?: string;
      address?: string;
      note?: string;
      balance_kurus: number;
    }>;
    actor_user_id: string;
    device_id: string;
  }) => invoke<CommitImportResult>("commit_import_batch", { input }),

  rollbackImportBatch: (
    shopId: string,
    batchId: string,
    actorUserId: string,
    deviceId: string
  ) =>
    invoke<RollbackImportResult>("rollback_import_batch", {
      shopId,
      batchId,
      actorUserId,
      deviceId,
    }),

  listImportBatches: (shopId: string) =>
    invoke<ImportBatchRecord[]>("list_import_batches", { shopId }),

  exportFullShopJson: (shopId: string, actorUserId: string) =>
    invoke<string>("export_full_shop_json", { shopId, actorUserId }),

  getPeriodReport: (
    shopId: string,
    startDate: string,
    endDate: string,
    inactiveDays: number
  ) =>
    invoke<PeriodReport>("get_period_report", {
      shopId,
      startDate,
      endDate,
      inactiveDays,
    }),

  // Counter & Ledger
  getDashboardSummary: (shopId: string) =>
    invoke<DashboardSummary>("get_dashboard_summary", { shopId }),

  listCustomersWithBalances: (
    shopId: string,
    searchQuery?: string,
    filter?: CustomerFilter
  ) =>
    invoke<CustomerBalance[]>("list_customers_with_balances", {
      shopId,
      searchQuery: searchQuery || null,
      filter: filter || "aktif",
    }),

  createCustomer: (input: {
    shop_id: string;
    full_name: string;
    nickname?: string;
    phone?: string;
    address?: string;
    note?: string;
    credit_limit_kurus: number;
    due_days: number;
    created_by: string;
  }) => invoke<CustomerBalance>("create_customer", { input }),

  updateCustomer: (input: {
    id: string;
    shop_id: string;
    full_name: string;
    nickname?: string;
    phone?: string;
    address?: string;
    note?: string;
    credit_limit_kurus: number;
    due_days: number;
    status: CustomerStatus;
    actor_user_id: string;
  }) => invoke<CustomerBalance>("update_customer", { input }),

  deleteCustomer: (shopId: string, customerId: string, actorUserId: string) =>
    invoke<string>("delete_customer", { shopId, customerId, actorUserId }),

  getCustomerBalance: (customerId: string) =>
    invoke<CustomerBalance>("get_customer_balance", { customerId }),

  recordDebt: (input: {
    shop_id: string;
    customer_id: string;
    amount_kurus: number;
    note?: string;
    items: LedgerItemInput[];
    created_by: string;
    device_id: string;
  }) => invoke<LedgerEntryRecord>("record_debt", { input }),

  recordCollection: (input: {
    shop_id: string;
    customer_id: string;
    amount_kurus: number;
    payment_method: PaymentMethod;
    note?: string;
    created_by: string;
    device_id: string;
  }) => invoke<LedgerEntryRecord>("record_collection", { input }),

  writeOffSmallChange: (input: {
    shop_id: string;
    customer_id: string;
    actor_user_id: string;
    device_id: string;
    max_abs_kurus: number;
  }) => invoke<LedgerEntryRecord>("write_off_small_change", { input }),

  editLedgerEntry: (input: {
    shop_id: string;
    target_entry_id: string;
    new_amount_kurus: number;
    new_note?: string;
    payment_method?: PaymentMethod;
    new_created_at?: string | null;
    actor_user_id: string;
    device_id: string;
  }) => invoke<LedgerEntryRecord>("edit_ledger_entry", { input }),

  voidLedgerEntry: (input: {
    shop_id: string;
    target_entry_id: string;
    reason: string;
    actor_user_id: string;
    device_id: string;
  }) => invoke<LedgerEntryRecord>("void_ledger_entry", { input }),

  listCustomerLedger: (customerId: string) =>
    invoke<LedgerEntryRecord[]>("list_customer_ledger", { customerId }),

  upsertDraft: (input: {
    draft_key: string;
    form_type: DraftFormType;
    customer_id?: string | null;
    payload_json: string;
    operator_id?: string | null;
  }) => invoke<DraftRecord>("upsert_draft", { input }),

  listRecoverableDrafts: () => invoke<DraftRecord[]>("list_recoverable_drafts"),
  discardDraft: (draftKey: string) => invoke<boolean>("discard_draft", { draftKey }),
  createManualBackup: () => invoke<string>("create_manual_backup"),
  safeFlushAndBackup: () => invoke<string>("safe_flush_and_backup"),
  openBackupFolder: (customDir?: string) =>
    invoke<string>("open_backup_folder", { customDir: customDir || null }),
  detectCloudDriveDir: () => invoke<string | null>("detect_cloud_drive_dir"),
  openPdfFolder: () => invoke<string>("open_pdf_folder"),
  saveHtmlAsPdf: (
    filename: string,
    htmlContent: string,
    options?: {
      openImmediately?: boolean;
      archiveType?: string;
      archiveTitle?: string;
    }
  ) =>
    invoke<string>("save_html_as_pdf", {
      filename,
      htmlContent,
      openImmediately: options?.openImmediately ?? false,
      archiveType: options?.archiveType ?? null,
      archiveTitle: options?.archiveTitle ?? null,
    }),
  saveExcelAndOpen: (
    filename: string,
    fileBase64: string,
    options?: {
      openImmediately?: boolean;
      archiveType?: string;
      archiveTitle?: string;
    }
  ) =>
    invoke<string>("save_excel_and_open", {
      filename,
      fileBase64,
      openImmediately: options?.openImmediately ?? true,
      archiveType: options?.archiveType ?? null,
      archiveTitle: options?.archiveTitle ?? null,
    }),
  saveTextDownload: (
    subdir: string,
    filename: string,
    content: string,
    options?: { archiveType?: string; archiveTitle?: string }
  ) =>
    invoke<string>("save_text_download", {
      subdir,
      filename,
      content,
      archiveType: options?.archiveType ?? null,
      archiveTitle: options?.archiveTitle ?? null,
    }),
  saveBackupToDownloads: () => invoke<string>("save_backup_to_downloads"),
  openFilePath: (path: string) => invoke<boolean>("open_file_path", { path }),
  showInFolder: (path: string) => invoke<void>("show_in_folder", { path }),
  listReportArchive: (limit = 80) =>
    invoke<ReportArchiveItem[]>("list_report_archive", { limit }),
  deleteReportArchiveItem: (id: string) =>
    invoke<boolean>("delete_report_archive_item", { id }),
  getShopSettings: (shopId: string) =>
    invoke<ShopSettings>("get_shop_settings", { shopId }),
  updateShopSettings: (input: {
    shop_id: string;
    actor_user_id: string;
    shop_name: string;
    shop_name_ar: string;
    phone: string;
    address: string;
    receipt_footer: string;
  }) => invoke<ShopSettings>("update_shop_settings", { input }),
  mobileAccessInfo: () => invoke<MobileAccessInfo>("mobile_access_info"),
  mobileAllowFirewall: () => invoke<void>("mobile_allow_firewall"),
  mobileResetToken: () => invoke<MobileAccessInfo>("mobile_reset_token"),
  mobileSetEnabled: (enabled: boolean) =>
    invoke<MobileAccessInfo>("mobile_set_enabled", { enabled }),
  mobileSetAllowWhenLocked: (allow: boolean) =>
    invoke<MobileAccessInfo>("mobile_set_allow_when_locked", { allow }),
  listPrinters: () => invoke<PrinterInfo[]>("list_printers"),
  printReceipt: (printer: string, title: string, lines: ReceiptLine[]) =>
    invoke<void>("print_receipt", { printer, title, lines }),
  openWhatsAppTarget: (url: string, mode: "app" | "chrome") =>
    invoke<string>("open_whatsapp_target", { url, mode }),
  listLocalBackups: () => invoke<BackupFileInfo[]>("list_local_backups"),
  restoreFromBackup: (sourceBackupPath: string, actorUserId: string) =>
    invoke<string>("restore_from_backup", { sourceBackupPath, actorUserId }),
  exportBackupBase64: () => invoke<[string, string]>("export_backup_base64"),
  restoreFromBackupBase64: (fileBase64: string, actorUserId: string) =>
    invoke<string>("restore_from_backup_base64", { fileBase64, actorUserId }),
};
