#![forbid(unsafe_code)]

use serde::{Serialize, Serializer};
use std::path::PathBuf;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("Could not open '{path}': {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("'{path}' is not a PDF or a supported image: {reason}")]
    UnsupportedFormat { path: PathBuf, reason: String },

    #[error("Could not read the PDF '{path}': {details}")]
    PdfExtraction { path: PathBuf, details: String },

    #[error("Could not read the image '{path}': {details}")]
    ImageDecoding { path: PathBuf, details: String },

    #[error("Text recognition failed: {details}")]
    OcrExecution { details: String },

    #[error("No text was found in '{path}'")]
    EmptyDocumentText { path: PathBuf },

    #[error("Cryptographic integrity mismatch for bundled asset '{asset}': expected SHA-256 {expected}, computed {actual}")]
    AssetIntegrityMismatch {
        asset: String,
        expected: String,
        actual: String,
    },

    #[error("The language model failed: {details}")]
    ModelInference { details: String },

    #[error("The tokenizer failed: {details}")]
    Tokenizer { details: String },

    #[error("The figures in this document could not be worked out")]
    MalformedModelJson {
        tokens_generated: usize,
        raw_output: String,
    },

    #[error("These figures cannot be posted: {violation}")]
    AccountingValidation { violation: String },

    #[error("Could not write '{path}': {details}")]
    CsvExport { path: PathBuf, details: String },

    #[error("The ledger file could not be used: {details}")]
    DatabaseStorage { details: String },

    #[error("{reason} (record {record_id}).")]
    DatabaseTamperDetected {
        record_id: String,
        reason: String,
        expected_hash: String,
        computed_hash: String,
    },

    #[error("Something went wrong inside VaultLedger: {details}")]
    Concurrency { details: String },

    #[error("This record is no longer in the ledger ({record_id})")]
    RecordNotFound { record_id: String },

    #[error("This file is already in the ledger as '{vendor_name}' ({transaction_date})")]
    DuplicateDocument {
        vendor_name: String,
        transaction_date: String,
    },

    #[error("Document reading is not available: {details}")]
    EngineUnavailable { details: String },
}

#[derive(Serialize)]
struct IpcErrorEnvelope<'a> {
    code: &'static str,
    recoverable: bool,
    message: String,
    context: Option<&'a str>,
}

impl VaultError {
    pub fn error_code(&self) -> &'static str {
        match self {
            VaultError::Io { .. } => "ERR_IO_ACCESS",
            VaultError::UnsupportedFormat { .. } => "ERR_UNSUPPORTED_FORMAT",
            VaultError::PdfExtraction { .. } => "ERR_PDF_PARSE",
            VaultError::ImageDecoding { .. } => "ERR_IMAGE_DECODE",
            VaultError::OcrExecution { .. } => "ERR_OCR_ENGINE",
            VaultError::EmptyDocumentText { .. } => "ERR_EMPTY_DOCUMENT",
            VaultError::AssetIntegrityMismatch { .. } => "ERR_ASSET_TAMPERED",
            VaultError::ModelInference { .. } => "ERR_GGUF_INFERENCE",
            VaultError::Tokenizer { .. } => "ERR_TOKENIZER",
            VaultError::MalformedModelJson { .. } => "ERR_LLM_JSON_SCHEMA",
            VaultError::AccountingValidation { .. } => "ERR_ACCOUNTING_INVARIANT",
            VaultError::CsvExport { .. } => "ERR_CSV_EXPORT",
            VaultError::DatabaseStorage { .. } => "ERR_SQLITE_STORAGE",
            VaultError::DatabaseTamperDetected { .. } => "ERR_SQLITE_TAMPER_DETECTED",
            VaultError::Concurrency { .. } => "ERR_WORKER_PANIC",
            VaultError::RecordNotFound { .. } => "ERR_RECORD_NOT_FOUND",
            VaultError::DuplicateDocument { .. } => "ERR_DUPLICATE_DOCUMENT",
            VaultError::EngineUnavailable { .. } => "ERR_ENGINE_UNAVAILABLE",
        }
    }

    pub fn is_recoverable(&self) -> bool {
        match self {
            VaultError::Io { .. } => true,
            VaultError::UnsupportedFormat { .. } => true,
            VaultError::PdfExtraction { .. } => true,
            VaultError::ImageDecoding { .. } => true,
            VaultError::OcrExecution { .. } => true,
            VaultError::EmptyDocumentText { .. } => true,
            VaultError::AssetIntegrityMismatch { .. } => false,
            VaultError::ModelInference { .. } => false,
            VaultError::Tokenizer { .. } => false,
            VaultError::MalformedModelJson { .. } => true,
            VaultError::AccountingValidation { .. } => true,
            VaultError::CsvExport { .. } => true,
            VaultError::DatabaseStorage { .. } => true,
            VaultError::DatabaseTamperDetected { .. } => false,
            VaultError::Concurrency { .. } => false,
            VaultError::RecordNotFound { .. } => true,
            VaultError::DuplicateDocument { .. } => true,
            VaultError::EngineUnavailable { .. } => true,
        }
    }
}

impl Serialize for VaultError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let envelope = IpcErrorEnvelope {
            code: self.error_code(),
            recoverable: self.is_recoverable(),
            message: self.to_string(),
            context: match self {
                VaultError::MalformedModelJson { raw_output, .. } => Some(raw_output.as_str()),
                VaultError::AccountingValidation { violation } => Some(violation.as_str()),
                VaultError::DatabaseTamperDetected { reason, .. } => Some(reason.as_str()),
                VaultError::Io { .. }
                | VaultError::UnsupportedFormat { .. }
                | VaultError::PdfExtraction { .. }
                | VaultError::ImageDecoding { .. }
                | VaultError::OcrExecution { .. }
                | VaultError::EmptyDocumentText { .. }
                | VaultError::AssetIntegrityMismatch { .. }
                | VaultError::ModelInference { .. }
                | VaultError::Tokenizer { .. }
                | VaultError::CsvExport { .. }
                | VaultError::DatabaseStorage { .. }
                | VaultError::Concurrency { .. }
                | VaultError::RecordNotFound { .. }
                | VaultError::DuplicateDocument { .. }
                | VaultError::EngineUnavailable { .. } => None,
            },
        };
        envelope.serialize(serializer)
    }
}
