#![forbid(unsafe_code)]

pub mod error;
pub mod exporter;
pub mod inference;
pub mod ingestion;
pub mod schema;
pub mod storage;

use crate::error::VaultError;
use crate::exporter::{export_double_entry_ledger, ExportSummary};
use crate::inference::GemmaExtractionEngine;
use crate::ingestion::DocumentIngestor;
use crate::schema::{
    AuditEvent, DatabaseAuditReport, ExtractedDocument, LedgerRecord, GENESIS_CHAIN_HASH,
};
use crate::storage::SqliteLedgerStore;
use chrono::{NaiveDate, Utc};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

const MODEL_FILES: [&str; 4] = [
    "models/gemma-2b-it-q4_k_m.gguf",
    "models/tokenizer.json",
    "ocr/text-detection.rten",
    "ocr/text-recognition.rten",
];

/// Marks a record entered by hand without a document behind it.
const NO_SOURCE_SHA256: &str = GENESIS_CHAIN_HASH;

pub struct DocumentReader {
    ingestor: DocumentIngestor,
    llm: GemmaExtractionEngine,
}

#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ReaderStatus {
    Loading,
    Ready { model_sha256: String },
    MissingFiles { folder: String, files: Vec<String> },
    Failed { details: String },
}

pub struct AppState {
    reader: Arc<Mutex<Option<DocumentReader>>>,
    reader_status: Arc<Mutex<ReaderStatus>>,
    store: Arc<Mutex<SqliteLedgerStore>>,
}

#[derive(Clone, Serialize)]
pub struct InferenceProgressEvent {
    pub file_name: String,
    pub tokens_generated: usize,
    pub latest_token: String,
}

#[derive(Clone, Serialize)]
pub struct VaultInfo {
    pub database_path: String,
    pub reader: ReaderStatus,
}

fn lock<'a, T>(mutex: &'a Mutex<T>, what: &str) -> Result<MutexGuard<'a, T>, VaultError> {
    mutex.lock().map_err(|_| VaultError::Concurrency {
        details: format!("{} is unusable after an earlier failure.", what),
    })
}

async fn run_blocking<T, F>(work: F) -> Result<T, VaultError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, VaultError> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|err| VaultError::Concurrency {
            details: format!("Background worker failed: {}", err),
        })?
}

async fn with_store<T, F>(state: &State<'_, AppState>, work: F) -> Result<T, VaultError>
where
    T: Send + 'static,
    F: FnOnce(&mut SqliteLedgerStore) -> Result<T, VaultError> + Send + 'static,
{
    let store = Arc::clone(&state.store);
    run_blocking(move || work(&mut *lock(&store, "The ledger database")?)).await
}

fn resolve_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

pub fn expand_tilde_path(path: &Path) -> Result<PathBuf, VaultError> {
    expand_tilde_with_home(path, resolve_home_dir().as_deref())
}

pub(crate) fn expand_tilde_with_home(
    path: &Path,
    home_dir: Option<&Path>,
) -> Result<PathBuf, VaultError> {
    let Some(raw) = path.to_str() else {
        return Ok(path.to_path_buf());
    };

    if raw == "~" {
        return match home_dir {
            Some(home) => Ok(home.to_path_buf()),
            None => Err(VaultError::Io {
                path: path.to_path_buf(),
                source: std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "Cannot expand '~': neither HOME nor USERPROFILE environment variable is set",
                ),
            }),
        };
    }

    if raw.starts_with("~/") || raw.starts_with("~\\") {
        let home = home_dir.ok_or_else(|| VaultError::Io {
            path: path.to_path_buf(),
            source: std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "Cannot expand '~': neither HOME nor USERPROFILE environment variable is set",
            ),
        })?;

        let remainder = raw[1..].trim_start_matches(['/', '\\']);
        if remainder.is_empty() {
            return Ok(home.to_path_buf());
        }
        return Ok(home.join(remainder));
    }

    Ok(path.to_path_buf())
}

fn resolve_source(file_path: &str) -> Result<(PathBuf, String), VaultError> {
    let expanded = expand_tilde_path(Path::new(file_path))?;
    let path = fs::canonicalize(&expanded).map_err(|source| VaultError::Io {
        path: expanded,
        source,
    })?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown_document")
        .to_string();
    Ok((path, name))
}

fn reject_duplicate(store: &SqliteLedgerStore, source_sha256: &str) -> Result<(), VaultError> {
    match store.find_by_source(source_sha256)? {
        Some(existing) => Err(VaultError::DuplicateDocument {
            vendor_name: existing.document.vendor_name,
            transaction_date: existing.document.transaction_date,
        }),
        None => Ok(()),
    }
}

#[tauri::command]
async fn ingest_and_extract_document(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
) -> Result<LedgerRecord, VaultError> {
    let reader = Arc::clone(&state.reader);
    let store = Arc::clone(&state.store);

    run_blocking(move || {
        let (path, file_name) = resolve_source(&file_path)?;
        // Checked before reading: extraction takes far longer than hashing the file.
        reject_duplicate(
            &*lock(&store, "The ledger database")?,
            &compute_file_sha256(&path)?,
        )?;

        let (ingested, document) = {
            let mut guard = lock(&reader, "The document reader")?;
            let reader = guard
                .as_mut()
                .ok_or_else(|| VaultError::EngineUnavailable {
                    details: "the language model is not loaded".to_string(),
                })?;
            let ingested = reader.ingestor.ingest_file(&path)?;
            let document = reader.llm.extract_structured_document(
                &ingested.extracted_text,
                |tokens_generated, piece| {
                    let _ = app.emit(
                        "vault://inference-progress",
                        InferenceProgressEvent {
                            file_name: file_name.clone(),
                            tokens_generated,
                            latest_token: piece.to_string(),
                        },
                    );
                },
            )?;
            (ingested, document)
        };

        let mut store = lock(&store, "The ledger database")?;
        reject_duplicate(&store, &ingested.sha256_hex)?;
        store.insert_record(
            Uuid::new_v4().to_string(),
            file_name,
            ingested.sha256_hex,
            ingested.extraction_method,
            Utc::now().to_rfc3339(),
            document,
        )
    })
    .await
}

#[tauri::command]
async fn create_manual_record(
    state: State<'_, AppState>,
    document: ExtractedDocument,
    source_path: Option<String>,
) -> Result<LedgerRecord, VaultError> {
    with_store(&state, move |store| {
        let (file_name, source_sha256) = match source_path {
            Some(raw) => {
                let (path, name) = resolve_source(&raw)?;
                let sha256 = compute_file_sha256(&path)?;
                reject_duplicate(store, &sha256)?;
                (name, sha256)
            }
            None => (String::new(), NO_SOURCE_SHA256.to_string()),
        };
        store.insert_record(
            Uuid::new_v4().to_string(),
            file_name,
            source_sha256,
            "MANUAL".to_string(),
            Utc::now().to_rfc3339(),
            document,
        )
    })
    .await
}

#[tauri::command]
async fn list_ledger_records(state: State<'_, AppState>) -> Result<Vec<LedgerRecord>, VaultError> {
    with_store(&state, |store| store.list_records()).await
}

#[tauri::command]
async fn list_audit_events(state: State<'_, AppState>) -> Result<Vec<AuditEvent>, VaultError> {
    with_store(&state, |store| store.list_audit_events()).await
}

#[tauri::command]
async fn update_ledger_record(
    state: State<'_, AppState>,
    record_id: String,
    updated_document: ExtractedDocument,
) -> Result<LedgerRecord, VaultError> {
    with_store(&state, move |store| {
        store.update_record(&record_id, updated_document)
    })
    .await
}

#[tauri::command]
async fn delete_ledger_record(
    state: State<'_, AppState>,
    record_id: String,
) -> Result<DatabaseAuditReport, VaultError> {
    with_store(&state, move |store| store.delete_record(&record_id)).await
}

#[tauri::command]
async fn verify_ledger_audit_chain(
    state: State<'_, AppState>,
) -> Result<DatabaseAuditReport, VaultError> {
    with_store(&state, |store| store.verify_full_chain()).await
}

fn parse_bound(bound: Option<String>) -> Result<Option<NaiveDate>, VaultError> {
    bound
        .map(|raw| {
            NaiveDate::parse_from_str(&raw, "%Y-%m-%d").map_err(|err| {
                VaultError::AccountingValidation {
                    violation: format!("'{}' is not a valid date: {}", raw, err),
                }
            })
        })
        .transpose()
}

/// Keeps the records dated within `from..=to`. A missing bound is open.
fn within_period(
    records: Vec<LedgerRecord>,
    from: Option<NaiveDate>,
    to: Option<NaiveDate>,
) -> Vec<LedgerRecord> {
    records
        .into_iter()
        .filter(|record| {
            NaiveDate::parse_from_str(&record.document.transaction_date, "%Y-%m-%d")
                .map(|date| from.is_none_or(|f| date >= f) && to.is_none_or(|t| date <= t))
                .unwrap_or(false)
        })
        .collect()
}

#[tauri::command]
async fn export_double_entry_csv(
    state: State<'_, AppState>,
    destination_path: String,
    from: Option<String>,
    to: Option<String>,
) -> Result<ExportSummary, VaultError> {
    let destination = expand_tilde_path(Path::new(&destination_path))?;
    let (from, to) = (parse_bound(from)?, parse_bound(to)?);

    with_store(&state, move |store| {
        store.verify_full_chain()?;
        let records = within_period(store.list_records()?, from, to);
        export_double_entry_ledger(&records, &destination)
    })
    .await
}

#[tauri::command]
async fn get_vault_info(state: State<'_, AppState>) -> Result<VaultInfo, VaultError> {
    let reader = lock(&state.reader_status, "The document reader")?.clone();
    with_store(&state, move |store| {
        Ok(VaultInfo {
            database_path: store.database_path().display().to_string(),
            reader,
        })
    })
    .await
}

fn compute_file_sha256(path: &Path) -> Result<String, VaultError> {
    let io_error = |source| VaultError::Io {
        path: path.to_path_buf(),
        source,
    };
    let mut file = fs::File::open(path).map_err(io_error)?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(io_error)?;
    Ok(hex::encode(hasher.finalize()))
}

/// Finds each model file in the bundled resources or in the user's own folder.
fn locate_model_files(app: &AppHandle, user_folder: &Path) -> Result<Vec<PathBuf>, ReaderStatus> {
    let mut found = Vec::new();
    let mut missing = Vec::new();

    for file in MODEL_FILES {
        let bundled = app
            .path()
            .resolve(format!("resources/{}", file), BaseDirectory::Resource)
            .ok();
        match bundled
            .into_iter()
            .chain([user_folder.join(file)])
            .find(|path| path.is_file())
        {
            Some(path) => found.push(path),
            None => missing.push(file.to_string()),
        }
    }

    if missing.is_empty() {
        Ok(found)
    } else {
        Err(ReaderStatus::MissingFiles {
            folder: user_folder.display().to_string(),
            files: missing,
        })
    }
}

fn load_reader(files: &[PathBuf]) -> Result<(DocumentReader, String), VaultError> {
    let model_sha256 = compute_file_sha256(&files[0])?;
    let llm = GemmaExtractionEngine::load_from_disk(&files[0], &files[1])?;
    let ingestor = DocumentIngestor::new(&files[2], &files[3])?;
    Ok((DocumentReader { ingestor, llm }, model_sha256))
}

/// Loads the models on a background thread, so the ledger is usable straight away and stays
/// usable when the models are missing.
fn spawn_reader_loader(app: AppHandle, user_folder: PathBuf) {
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let status = match locate_model_files(&app, &user_folder) {
            Err(missing) => missing,
            Ok(files) => match load_reader(&files) {
                Ok((reader, model_sha256)) => {
                    if let Ok(mut slot) = state.reader.lock() {
                        *slot = Some(reader);
                    }
                    ReaderStatus::Ready { model_sha256 }
                }
                Err(err) => ReaderStatus::Failed {
                    details: err.to_string(),
                },
            },
        };
        if let Ok(mut current) = state.reader_status.lock() {
            *current = status.clone();
        }
        let _ = app.emit("vault://reader-status", status);
    });
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_local_data_dir()?;
            let db_path = data_dir.join("vault_storage").join("vault_ledger.sqlite3");

            app.manage(AppState {
                reader: Arc::new(Mutex::new(None)),
                reader_status: Arc::new(Mutex::new(ReaderStatus::Loading)),
                store: Arc::new(Mutex::new(SqliteLedgerStore::open(&db_path)?)),
            });
            spawn_reader_loader(app.handle().clone(), data_dir);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ingest_and_extract_document,
            create_manual_record,
            list_ledger_records,
            list_audit_events,
            update_ledger_record,
            delete_ledger_record,
            verify_ledger_audit_chain,
            export_double_entry_csv,
            get_vault_info,
        ])
        .run(tauri::generate_context!())
        .expect("VaultLedger could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expand_tilde_expands_home_and_subpaths() {
        let home = Path::new("/home/alice");

        assert_eq!(
            expand_tilde_with_home(Path::new("~"), Some(home)).unwrap(),
            PathBuf::from("/home/alice")
        );
        assert_eq!(
            expand_tilde_with_home(Path::new("~/"), Some(home)).unwrap(),
            PathBuf::from("/home/alice")
        );
        assert_eq!(
            expand_tilde_with_home(Path::new("~/Documents/invoice.pdf"), Some(home)).unwrap(),
            PathBuf::from("/home/alice/Documents/invoice.pdf")
        );
        assert_eq!(
            expand_tilde_with_home(Path::new("~//Documents/journal_2026.csv"), Some(home)).unwrap(),
            PathBuf::from("/home/alice/Documents/journal_2026.csv")
        );
        assert_eq!(
            expand_tilde_with_home(Path::new("~\\Documents\\journal_2026.csv"), Some(home))
                .unwrap(),
            PathBuf::from("/home/alice").join("Documents\\journal_2026.csv")
        );
    }

    #[test]
    fn expand_tilde_leaves_non_home_paths_unchanged() {
        let home = Path::new("/home/alice");

        assert_eq!(
            expand_tilde_with_home(Path::new("/tmp/invoice.pdf"), Some(home)).unwrap(),
            PathBuf::from("/tmp/invoice.pdf")
        );
        assert_eq!(
            expand_tilde_with_home(Path::new("relative/invoice.pdf"), Some(home)).unwrap(),
            PathBuf::from("relative/invoice.pdf")
        );
        assert_eq!(
            expand_tilde_with_home(Path::new("~bob/invoice.pdf"), Some(home)).unwrap(),
            PathBuf::from("~bob/invoice.pdf")
        );
        assert_eq!(
            expand_tilde_with_home(Path::new("/var/~/invoice.pdf"), Some(home)).unwrap(),
            PathBuf::from("/var/~/invoice.pdf")
        );
    }

    #[test]
    fn expand_tilde_errors_when_home_is_missing() {
        let err = expand_tilde_with_home(Path::new("~/Documents/invoice.pdf"), None).unwrap_err();
        assert!(matches!(err, VaultError::Io { .. }));

        let bare_err = expand_tilde_with_home(Path::new("~"), None).unwrap_err();
        assert!(matches!(bare_err, VaultError::Io { .. }));

        // Non-tilde paths still succeed even without HOME set.
        assert_eq!(
            expand_tilde_with_home(Path::new("/tmp/invoice.pdf"), None).unwrap(),
            PathBuf::from("/tmp/invoice.pdf")
        );
    }

    #[test]
    fn expand_tilde_path_uses_environment_home() {
        if let Some(expected_home) = resolve_home_dir() {
            let expanded = expand_tilde_path(Path::new("~/Documents/invoice.pdf")).unwrap();
            assert_eq!(expanded, expected_home.join("Documents/invoice.pdf"));
        }
    }

    #[test]
    fn period_filter_includes_both_bounds() {
        let record = |date: &str| LedgerRecord {
            record_id: date.to_string(),
            source_file_name: String::new(),
            source_sha256: NO_SOURCE_SHA256.to_string(),
            extraction_method: "MANUAL".to_string(),
            ingested_at_utc: "2026-10-20T10:00:00Z".to_string(),
            document: ExtractedDocument {
                vendor_name: "Vendor".to_string(),
                invoice_number: None,
                transaction_date: date.to_string(),
                currency: "MAD".to_string(),
                net_amount: 1.0,
                tax_amount: 0.0,
                total_amount: 1.0,
                tax_rate_percent: None,
                expense_category: crate::schema::ExpenseCategory::Other,
                confidence_score: 1.0,
                raw_notes: None,
            },
            row_audit_hash: String::new(),
            prev_chain_hash: String::new(),
            chain_hash: String::new(),
        };
        let all = ["2026-09-30", "2026-10-01", "2026-10-31", "2026-11-01"].map(record);
        let kept = within_period(
            all.to_vec(),
            parse_bound(Some("2026-10-01".to_string())).unwrap(),
            parse_bound(Some("2026-10-31".to_string())).unwrap(),
        );
        let ids: Vec<&str> = kept.iter().map(|r| r.record_id.as_str()).collect();
        assert_eq!(ids, ["2026-10-01", "2026-10-31"]);
        assert_eq!(within_period(all.to_vec(), None, None).len(), 4);
        assert!(parse_bound(Some("October".to_string())).is_err());
    }
}
