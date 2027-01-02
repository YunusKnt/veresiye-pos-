use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UserRole {
    Admin,
    Kasiyer,
}

impl UserRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            UserRole::Admin => "admin",
            UserRole::Kasiyer => "kasiyer",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "admin" => Some(UserRole::Admin),
            "kasiyer" => Some(UserRole::Kasiyer),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CustomerStatus {
    Aktif,
    KaraListe,
    Arsiv,
}

impl CustomerStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            CustomerStatus::Aktif => "aktif",
            CustomerStatus::KaraListe => "kara_liste",
            CustomerStatus::Arsiv => "arsiv",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LedgerEntryType {
    Borc,
    Tahsilat,
    Devir,
    Iptal,
    Yuvarlama,
}

impl LedgerEntryType {
    pub fn as_str(&self) -> &'static str {
        match self {
            LedgerEntryType::Borc => "borc",
            LedgerEntryType::Tahsilat => "tahsilat",
            LedgerEntryType::Devir => "devir",
            LedgerEntryType::Iptal => "iptal",
            LedgerEntryType::Yuvarlama => "yuvarlama",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PaymentMethod {
    Nakit,
    Kart,
    Havale,
}

impl PaymentMethod {
    pub fn as_str(&self) -> &'static str {
        match self {
            PaymentMethod::Nakit => "nakit",
            PaymentMethod::Kart => "kart",
            PaymentMethod::Havale => "havale",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserSummary {
    pub id: String,
    pub shop_id: String,
    pub full_name: String,
    pub email_or_phone: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionContext {
    pub shop_id: String,
    pub shop_name: String,
    pub device_id: String,
    pub users: Vec<UserSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateCustomerInput {
    pub shop_id: String,
    pub full_name: String,
    pub nickname: Option<String>,
    pub phone: Option<String>,
    pub address: Option<String>,
    pub note: Option<String>,
    pub credit_limit_kurus: i64,
    pub due_days: i64,
    pub created_by: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCustomerInput {
    pub id: String,
    pub shop_id: String,
    pub full_name: String,
    pub nickname: Option<String>,
    pub phone: Option<String>,
    pub address: Option<String>,
    pub note: Option<String>,
    pub credit_limit_kurus: i64,
    pub due_days: i64,
    pub status: CustomerStatus,
    pub actor_user_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomerBalance {
    pub customer_id: String,
    pub shop_id: String,
    pub full_name: String,
    pub nickname: String,
    pub phone: String,
    pub address: String,
    pub note: String,
    pub credit_limit_kurus: i64,
    pub due_days: i64,
    pub status: String,
    pub balance_kurus: i64,
    pub total_debit_kurus: i64,
    pub total_credit_kurus: i64,
    pub entry_count: i64,
    pub last_tx_at: Option<String>,
    pub last_payment_at: Option<String>,
    pub is_over_limit: bool,
    pub is_overdue: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSummary {
    pub total_receivables_kurus: i64,
    pub all_time_debt_kurus: i64,
    pub all_time_collection_kurus: i64,
    pub today_debt_kurus: i64,
    pub today_collection_kurus: i64,
    pub overdue_customer_count: i64,
    pub over_limit_customer_count: i64,
    pub active_customer_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerItemInput {
    pub product_name: String,
    pub barcode: Option<String>,
    pub quantity: f64,
    pub unit_price_kurus: i64,
    pub line_total_kurus: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerItemRecord {
    pub id: String,
    pub ledger_entry_id: String,
    pub product_name: String,
    pub barcode: String,
    pub quantity: f64,
    pub unit_price_kurus: i64,
    pub line_total_kurus: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordDebtInput {
    pub shop_id: String,
    pub customer_id: String,
    pub amount_kurus: i64,
    pub note: Option<String>,
    pub items: Vec<LedgerItemInput>,
    pub created_by: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordCollectionInput {
    pub shop_id: String,
    pub customer_id: String,
    pub amount_kurus: i64,
    pub payment_method: PaymentMethod,
    pub note: Option<String>,
    pub created_by: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordOpeningBalanceInput {
    pub shop_id: String,
    pub customer_id: String,
    pub signed_amount_kurus: i64,
    pub note: Option<String>,
    pub import_batch_id: Option<String>,
    pub created_by: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WriteOffSmallChangeInput {
    pub shop_id: String,
    pub customer_id: String,
    pub actor_user_id: String,
    pub device_id: String,
    pub max_abs_kurus: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditLedgerEntryInput {
    pub shop_id: String,
    pub target_entry_id: String,
    pub new_amount_kurus: i64,
    pub new_note: Option<String>,
    pub payment_method: Option<PaymentMethod>,
    #[serde(default)]
    pub new_created_at: Option<String>,
    pub actor_user_id: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoidEntryInput {
    pub shop_id: String,
    pub target_entry_id: String,
    pub reason: String,
    pub actor_user_id: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerEntryRecord {
    pub id: String,
    pub shop_id: String,
    pub customer_id: String,
    pub entry_type: String,
    pub signed_amount_kurus: i64,
    pub payment_method: Option<String>,
    pub note: String,
    pub reverses_entry_id: Option<String>,
    pub import_batch_id: Option<String>,
    pub created_by: String,
    pub created_by_name: String,
    pub device_id: String,
    pub created_at: String,
    pub is_voided: bool,
    pub items: Vec<LedgerItemRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DraftRecord {
    pub draft_key: String,
    pub form_type: String,
    pub customer_id: Option<String>,
    pub payload_json: String,
    pub operator_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertDraftInput {
    pub draft_key: String,
    pub form_type: String,
    pub customer_id: Option<String>,
    pub payload_json: String,
    pub operator_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbHealthStatus {
    pub journal_mode: String,
    pub synchronous_level: i64,
    pub foreign_keys_enabled: bool,
    pub pending_outbox_count: i64,
    pub recoverable_draft_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShopSettings {
    pub shop_id: String,
    pub shop_name: String,
    pub shop_name_ar: String,
    pub phone: String,
    pub address: String,
    pub receipt_footer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateShopSettingsInput {
    pub shop_id: String,
    pub actor_user_id: String,
    pub shop_name: String,
    pub shop_name_ar: String,
    pub phone: String,
    pub address: String,
    pub receipt_footer: String,
}
