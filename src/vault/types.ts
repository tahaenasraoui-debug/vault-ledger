export type Category =
  | "SoftwareAndSaaS"
  | "HardwareAndEquipment"
  | "OfficeSupplies"
  | "TravelAndTransport"
  | "MealsAndEntertainment"
  | "ProfessionalServices"
  | "Utilities"
  | "Other";

export interface LedgerDocument {
  vendor_name: string;
  invoice_number: string | null;
  transaction_date: string;
  currency: string;
  net_amount: number;
  tax_amount: number;
  total_amount: number;
  tax_rate_percent: number | null;
  expense_category: Category;
  confidence_score: number;
  raw_notes: string | null;
}

export interface LedgerRecord {
  record_id: string;
  source_file_name: string;
  source_sha256: string;
  extraction_method: string;
  ingested_at_utc: string;
  document: LedgerDocument;
  row_audit_hash: string;
  prev_chain_hash: string;
  chain_hash: string;
}

export interface AuditEvent {
  event_id: number;
  record_id: string;
  event_type: "INSERT" | "UPDATE" | "DELETE";
  occurred_at_utc: string;
  snapshot: LedgerRecord;
  event_chain_hash: string;
}

export interface AuditReport {
  verified_at_utc: string;
  active_records_verified: number;
  audit_events_verified: number;
  head_chain_hash: string;
  head_event_hash: string;
  integrity_valid: boolean;
}

export type ReaderStatus =
  | { state: "loading" }
  | { state: "ready"; model_sha256: string }
  | { state: "missing_files"; folder: string; files: string[] }
  | { state: "failed"; details: string }
  | { state: "browser" };

export interface VaultInfo {
  database_path: string;
  reader: ReaderStatus;
}

export interface ExportSummary {
  destination_path: string;
  documents_exported: number;
  journal_rows_written: number;
}

export interface VaultError {
  code: string;
  message: string;
}

/** A document the user picked or dropped: a path on the desktop, a File in the browser. */
export interface Source {
  name: string;
  path?: string;
  file?: File;
}

export interface DateRange {
  from: string | null;
  to: string | null;
}

export interface Vault {
  info(): Promise<VaultInfo>;
  onReaderStatus(listener: (status: ReaderStatus) => void): void;
  list(): Promise<LedgerRecord[]>;
  history(): Promise<AuditEvent[]>;
  verify(): Promise<AuditReport>;
  pickDocuments(): Promise<Source[]>;
  onDrop(hover: (over: boolean) => void, drop: (sources: Source[]) => void): void;
  extract(source: Source, onProgress: (tokens: number) => void): Promise<LedgerRecord>;
  create(document: LedgerDocument, source: Source | null): Promise<LedgerRecord>;
  update(id: string, document: LedgerDocument): Promise<LedgerRecord>;
  remove(id: string): Promise<void>;
  /** Resolves to null when the user cancels the save dialog. */
  exportCsv(range: DateRange, suggestedName: string): Promise<ExportSummary | null>;
  /** Only in the browser version, where the ledger starts with sample records. */
  clear?(): Promise<void>;
}
