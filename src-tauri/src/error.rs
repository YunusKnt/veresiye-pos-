use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Veritabani hatasi: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("Dosya sistemi hatasi: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON serilestirme hatasi: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Gecersiz veri: {0}")]
    Validation(String),

    #[error("Kayit bulunamadi: {0}")]
    NotFound(String),

    #[error("Yetkisiz islem: {0}")]
    Forbidden(String),

    #[error("Cakisma: {0}")]
    Conflict(String),

    #[error("Cokme guvenligi dogrulama hatasi: {0}")]
    CrashSafety(String),

    #[error("{0}")]
    Printer(String),

    #[error("Kilit hatasi: veritabani baglantisi alinamadi")]
    LockPoisoned,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
