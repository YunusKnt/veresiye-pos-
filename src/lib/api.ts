import { invoke } from "@tauri-apps/api/core";
import type {
  AuthSessionView,
  BackupStatus,
  BackupFileInfo,
  BackupSummary,
  GDriveStatus,
  DriveBackup,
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
  RollbackImportResult,
  SessionContext,
  SyncRunResult,
  SyncStatusInfo,
  UserSummary,
} from "../types/domain";

export const api = {
  getDbHealth: () => invoke<DbHealthStatus>("get_db_health"),
  getSessionContext: () => invoke<SessionContext>("get_session_context"),

  // Auth
  restoreCachedSession: () => invoke<AuthSessionView | null>("restore_cached_session"),
  loginWithPassword: (input: { email_or_phone: string; password: string }) =>
    invoke<AuthSessionView>("login_with_password", { input }),
  unlockWithPin: (input: { user_id: string; pin: string }) =>
    invoke<AuthSessionView>("unlock_with_pin", { input }),
  logout: () => invoke<void>("logout"),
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

  // Migration & Reports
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
      credit_limit_kurus?: number;
      archived?: boolean;
      customer_created_at?: string;
      history?: ExaMovement[];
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
  getBackupStatus: () => invoke<BackupStatus>("get_backup_status"),
  getExtraBackupDir: () => invoke<string>("get_extra_backup_dir"),
  setExtraBackupDir: (dir: string) => invoke<void>("set_extra_backup_dir", { dir }),
  readExaBackup: (bytes: number[]) => invoke<ExaPreview>("read_exa_backup", { bytes }),
  getOwnerWhatsApp: () => invoke<string>("get_owner_whatsapp"),
  setOwnerWhatsApp: (phone: string) => invoke<void>("set_owner_whatsapp", { phone }),
  gdriveStatus: () => invoke<GDriveStatus>("gdrive_status"),
  gdriveStartAuth: () => invoke<string>("gdrive_start_auth"),
  gdriveFinishAuth: () => invoke<GDriveStatus>("gdrive_finish_auth"),
  gdriveDisconnect: () => invoke<void>("gdrive_disconnect"),
  gdriveUploadLatest: () => invoke<void>("gdrive_upload_latest"),
  gdriveListBackups: () => invoke<DriveBackup[]>("gdrive_list_backups"),
  gdriveDownloadBackup: (fileId: string, name: string) =>
    invoke<string>("gdrive_download_backup", { fileId, name }),
  restoreFromUpload: (dataB64: string, actorUserId: string) =>
    invoke<string>("restore_from_upload", { dataB64, actorUserId }),
  getBackupSummary: (path: string) => invoke<BackupSummary>("get_backup_summary", { path }),
  stageUploadedBackup: (dataB64: string) => invoke<string>("stage_uploaded_backup", { dataB64 }),
  listLocalBackups: () => invoke<BackupFileInfo[]>("list_local_backups"),
  restoreFromBackup: (sourceBackupPath: string, actorUserId: string) =>
    invoke<string>("restore_from_backup", { sourceBackupPath, actorUserId }),
  exportBackupBase64: () => invoke<[string, string]>("export_backup_base64"),
};

export interface ExaMovement {
  entry_type: "borc" | "tahsilat" | "devir";
  signed_amount_kurus: number;
  note: string;
  created_at: string;
}

export interface ExaCustomerMeta {
  archived: boolean;
  credit_limit_kurus: number;
  created_at: string | null;
  history: ExaMovement[];
}

export interface ExaPreview {
  importable_movement_count: number;
  meta: Record<string, ExaCustomerMeta>;
  firm_name: string;
  backup_date: string;
  customer_count: number;
  movement_count: number;
  headers: string[];
  rows: string[][];
}
