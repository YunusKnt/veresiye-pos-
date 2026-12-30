export type UserRole = "admin" | "kasiyer";
export type CustomerStatus = "aktif" | "kara_liste" | "arsiv";
export type LedgerEntryType = "borc" | "tahsilat" | "devir" | "iptal" | "yuvarlama";
export type PaymentMethod = "nakit" | "kart" | "havale";
export type DraftFormType = "borc" | "tahsilat" | "musteri";
export type SyncStateKind = "synced" | "offline" | "syncing" | "error";
export type DuplicateStrategy = "merge" | "skip" | "create_new";
export type CustomerFilter =
  | "aktif"
  | "borclular"
  | "limit_asan"
  | "vadesi_gecen"
  | "kara_liste"
  | "arsiv"
  | "tumu";

export interface UserSummary {
  id: string;
  shop_id: string;
  full_name: string;
  email_or_phone: string;
  role: UserRole;
}

export interface SessionContext {
  shop_id: string;
  shop_name: string;
  device_id: string;
  users: UserSummary[];
}

export interface AuthSessionView {
  session_id: string;
  user: UserSummary;
  offline_mode: boolean;
  expires_at: string;
}

export interface SyncStatusInfo {
  status: SyncStateKind;
  pending_count: number;
  last_synced_at: string | null;
  last_error: string | null;
  is_configured: boolean;
  supabase_url: string;
}

export interface SyncRunResult {
  pushed_count: number;
  pulled_customers: number;
  pulled_ledger_entries: number;
  status: SyncStatusInfo;
}

export interface DbHealthStatus {
  journal_mode: string;
  synchronous_level: number;
  foreign_keys_enabled: boolean;
  pending_outbox_count: number;
  recoverable_draft_count: number;
}

export interface DashboardSummary {
  total_receivables_kurus: number;
  all_time_debt_kurus: number;
  all_time_collection_kurus: number;
  today_debt_kurus: number;
  today_collection_kurus: number;
  overdue_customer_count: number;
  over_limit_customer_count: number;
  active_customer_count: number;
}

export interface CustomerBalance {
  customer_id: string;
  shop_id: string;
  full_name: string;
  nickname: string;
  phone: string;
  address: string;
  note: string;
  credit_limit_kurus: number;
  due_days: number;
  status: CustomerStatus;
  balance_kurus: number;
  total_debit_kurus: number;
  total_credit_kurus: number;
  entry_count: number;
  last_tx_at: string | null;
  last_payment_at: string | null;
  is_over_limit: boolean;
  is_overdue: boolean;
}

export interface LedgerItemInput {
  product_name: string;
  barcode?: string;
  quantity: number;
  unit_price_kurus: number;
  line_total_kurus: number;
}

export interface LedgerItemRecord {
  id: string;
  ledger_entry_id: string;
  product_name: string;
  barcode: string;
  quantity: number;
  unit_price_kurus: number;
  line_total_kurus: number;
}

export interface LedgerEntryRecord {
  id: string;
  shop_id: string;
  customer_id: string;
  entry_type: LedgerEntryType;
  signed_amount_kurus: number;
  payment_method: PaymentMethod | null;
  note: string;
  reverses_entry_id: string | null;
  import_batch_id: string | null;
  created_by: string;
  created_by_name: string;
  device_id: string;
  created_at: string;
  is_voided: boolean;
  items: LedgerItemRecord[];
}

export interface DraftRecord {
  draft_key: string;
  form_type: DraftFormType;
  customer_id: string | null;
  payload_json: string;
  operator_id: string | null;
  updated_at: string;
}

export interface ImportBatchRecord {
  id: string;
  shop_id: string;
  source_filename: string;
  row_count: number;
  rolled_back_at: string | null;
  created_by: string;
  created_at: string;
}

export interface CommitImportResult {
  batch: ImportBatchRecord;
  created_customers: number;
  merged_customers: number;
  skipped_rows: number;
  ledger_entries_created: number;
}

export interface RollbackImportResult {
  batch_id: string;
  reversed_entries: number;
}

export interface MonthlyTrendPoint {
  month_key: string; // YYYY-MM
  debt_kurus: number;
  collection_kurus: number;
  net_kurus: number;
  tx_count: number;
}

export interface PeriodReport {
  start_date: string;
  end_date: string;
  total_debt_kurus: number;
  total_collection_kurus: number;
  cash_collection_kurus: number;
  card_collection_kurus: number;
  transfer_collection_kurus: number;
  net_change_kurus: number;
  entry_count: number;
  collection_rate_pct: number;
  monthly_trend: MonthlyTrendPoint[];
  top_debtors: CustomerBalance[];
  inactive_debtors: CustomerBalance[];
}

export interface ReportArchiveItem {
  id: string;
  report_type: string;
  title: string;
  file_path: string;
  created_at: string;
  exists_on_disk: boolean;
}

export interface ShopSettings {
  shop_id: string;
  shop_name: string;
  shop_name_ar: string;
  phone: string;
  address: string;
  receipt_footer: string;
}

export interface AppNotifyFn {
  (message: string, type?: "success" | "error" | "info", filePath?: string): void;
}
