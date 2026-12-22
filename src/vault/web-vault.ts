// The browser version of the vault. It keeps the same hash chain and history as the desktop app
// (src-tauri/src/storage.rs) in localStorage. It cannot read documents: that needs the local model.
import { ACCOUNTS, NO_SOURCE, inRange, journalCsv, toCents } from "../ledger";
import { sampleLedger } from "./sample";
import type { AuditEvent, AuditReport, LedgerDocument, LedgerRecord, Source, Vault, VaultError } from "./types";

const STORAGE_KEY = "vaultledger.v1";
const GENESIS = "0".repeat(64);

type StoredEvent = Omit<AuditEvent, "snapshot"> & { snapshot_json: string; row_audit_hash: string; prev_event_hash: string };
interface Ledger {
  records: LedgerRecord[];
  events: StoredEvent[];
}

const fail = (code: string, message: string): VaultError => ({ code, message });

async function sha256(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function rowHash(doc: LedgerDocument, id: string): Promise<string> {
  return sha256(
    [
      id, doc.vendor_name, doc.invoice_number ?? "NONE", doc.transaction_date, doc.currency,
      toCents(doc.net_amount), toCents(doc.tax_amount), toCents(doc.total_amount), toCents(doc.tax_rate_percent ?? 0),
      ACCOUNTS[doc.expense_category].gl,
    ].join("|"),
  );
}

export const chainHash = (prev: string, r: LedgerRecord) =>
  sha256([prev, r.record_id, r.source_sha256, r.ingested_at_utc, r.row_audit_hash].join("|"));

const eventHash = (e: StoredEvent) =>
  sha256([e.prev_event_hash, e.record_id, e.event_type, e.occurred_at_utc, e.row_audit_hash, e.snapshot_json].join("|"));

function validated(doc: LedgerDocument): LedgerDocument {
  const invalid = (message: string) => fail("ERR_ACCOUNTING_INVARIANT", message);
  const date = new Date(`${doc.transaction_date}T00:00:00Z`);
  if (!doc.vendor_name.trim()) throw invalid("Enter a vendor.");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== doc.transaction_date) throw invalid("Enter a valid date.");
  if (!/^[A-Z]{3}$/.test(doc.currency)) throw invalid("Enter a three-letter currency code.");
  const [net, tax, total] = [doc.net_amount, doc.tax_amount, doc.total_amount].map(toCents);
  if (!(net >= 0 && tax >= 0 && total > 0)) throw invalid("Amounts cannot be negative, and the total must be above zero.");
  if (net + tax !== total) throw invalid("Net and tax do not add up to the total.");
  return {
    ...doc,
    vendor_name: doc.vendor_name.trim(),
    invoice_number: doc.invoice_number?.trim() || null,
    tax_rate_percent: net > 0 ? Math.round((tax / net) * 10000) / 100 : 0,
  };
}

export class WebVault implements Vault {
  private constructor(private ledger: Ledger, private storage: Pick<Storage, "setItem">) {}

  static async open(storage: Pick<Storage, "getItem" | "setItem">): Promise<WebVault> {
    const saved = storage.getItem(STORAGE_KEY);
    if (saved) return new WebVault(JSON.parse(saved) as Ledger, storage);
    const vault = new WebVault({ records: [], events: [] }, storage);
    for (const entry of sampleLedger()) {
      const hash = entry.file ? await sha256(`sample:${entry.file}`) : NO_SOURCE;
      const record = await vault.insert(entry.document, entry.file ?? "", hash, entry.method, entry.addedAt);
      if (entry.correction) await vault.amend(record.record_id, { ...entry.document, ...entry.correction }, entry.correctedAt);
    }
    vault.save();
    return vault;
  }

  private save() {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(this.ledger));
  }

  private async log(type: AuditEvent["event_type"], record: LedgerRecord, at: string) {
    const event: StoredEvent = {
      event_id: this.ledger.events.length + 1,
      record_id: record.record_id,
      event_type: type,
      occurred_at_utc: at,
      snapshot_json: JSON.stringify(record),
      row_audit_hash: record.row_audit_hash,
      prev_event_hash: this.ledger.events.at(-1)?.event_chain_hash ?? GENESIS,
      event_chain_hash: "",
    };
    event.event_chain_hash = await eventHash(event);
    this.ledger.events.push(event);
  }

  private async relink() {
    let prev = GENESIS;
    for (const record of this.ledger.records) {
      record.prev_chain_hash = prev;
      prev = record.chain_hash = await chainHash(prev, record);
    }
  }

  private async insert(doc: LedgerDocument, file: string, sourceHash: string, method: string, at: string) {
    const record: LedgerRecord = {
      record_id: crypto.randomUUID(),
      source_file_name: file,
      source_sha256: sourceHash,
      extraction_method: method,
      ingested_at_utc: at,
      document: validated(doc),
      row_audit_hash: "",
      prev_chain_hash: this.ledger.records.at(-1)?.chain_hash ?? GENESIS,
      chain_hash: "",
    };
    record.row_audit_hash = await rowHash(record.document, record.record_id);
    record.chain_hash = await chainHash(record.prev_chain_hash, record);
    this.ledger.records.push(record);
    await this.log("INSERT", record, at);
    return record;
  }

  private async amend(id: string, doc: LedgerDocument, at = new Date().toISOString()) {
    const record = this.find(id);
    record.document = validated(doc);
    record.row_audit_hash = await rowHash(record.document, id);
    await this.relink();
    await this.log("UPDATE", record, at);
    return record;
  }

  private find(id: string): LedgerRecord {
    const record = this.ledger.records.find((r) => r.record_id === id);
    if (!record) throw fail("ERR_RECORD_NOT_FOUND", "This record is no longer in the ledger.");
    return record;
  }

  async info() {
    return { database_path: "This browser's storage", reader: { state: "browser" as const } };
  }

  onReaderStatus() {}

  async list() {
    return structuredClone(this.ledger.records);
  }

  async history() {
    return this.ledger.events
      .map(({ snapshot_json, ...event }) => ({ ...event, snapshot: JSON.parse(snapshot_json) as LedgerRecord }))
      .reverse();
  }

  async verify(): Promise<AuditReport> {
    const tampered = (id: string, what: string) => fail("ERR_SQLITE_TAMPER_DETECTED", `${what} (record ${id}).`);
    const expected = new Map<string, string>();
    let headEvent = GENESIS;
    for (const event of this.ledger.events) {
      if (event.prev_event_hash !== headEvent || (await eventHash(event)) !== event.event_chain_hash)
        throw tampered(event.record_id, "An entry in the history does not match its fingerprint");
      headEvent = event.event_chain_hash;
      if (event.event_type === "DELETE") expected.delete(event.record_id);
      else expected.set(event.record_id, event.row_audit_hash);
    }
    let head = GENESIS;
    for (const record of this.ledger.records) {
      const { record_id: id, row_audit_hash: row } = record;
      if ((await rowHash(record.document, id)) !== row || expected.get(id) !== row)
        throw tampered(id, "A record does not match its fingerprint");
      if (record.prev_chain_hash !== head || (await chainHash(head, record)) !== record.chain_hash)
        throw tampered(id, "The link between two records is broken");
      head = record.chain_hash;
      expected.delete(id);
    }
    for (const id of expected.keys()) throw tampered(id, "A record is in the history but missing from the ledger");
    return {
      verified_at_utc: new Date().toISOString(),
      active_records_verified: this.ledger.records.length,
      audit_events_verified: this.ledger.events.length,
      head_chain_hash: head,
      head_event_hash: headEvent,
      integrity_valid: true,
    };
  }

  pickDocuments(): Promise<Source[]> {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = ".pdf,.png,.jpg,.jpeg,.tif,.tiff,.webp";
      input.onchange = () => resolve(Array.from(input.files ?? [], (file) => ({ name: file.name, file })));
      input.oncancel = () => resolve([]);
      input.click();
    });
  }

  onDrop(hover: (over: boolean) => void, drop: (sources: Source[]) => void) {
    const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    window.addEventListener("dragover", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      hover(true);
    });
    window.addEventListener("dragleave", (e) => {
      if (!e.relatedTarget) hover(false);
    });
    window.addEventListener("drop", (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      hover(false);
      drop(Array.from(e.dataTransfer?.files ?? [], (file) => ({ name: file.name, file })));
    });
  }

  async extract(source: Source): Promise<LedgerRecord> {
    await this.sourceHash(source);
    throw fail("ERR_ENGINE_UNAVAILABLE", "Only the desktop app can read documents. Enter the figures by hand.");
  }

  private async sourceHash(source: Source): Promise<string> {
    const hash = await sha256(await source.file!.arrayBuffer());
    const existing = this.ledger.records.find((r) => r.source_sha256 === hash)?.document;
    if (existing)
      throw fail("ERR_DUPLICATE_DOCUMENT", `This file is already in the ledger as '${existing.vendor_name}' (${existing.transaction_date})`);
    return hash;
  }

  async create(doc: LedgerDocument, source: Source | null) {
    await this.verify();
    const hash = source ? await this.sourceHash(source) : NO_SOURCE;
    const record = await this.insert(doc, source?.name ?? "", hash, "MANUAL", new Date().toISOString());
    this.save();
    return structuredClone(record);
  }

  async update(id: string, doc: LedgerDocument) {
    await this.verify();
    const record = await this.amend(id, doc);
    this.save();
    return structuredClone(record);
  }

  async remove(id: string) {
    await this.verify();
    const record = this.find(id);
    this.ledger.records = this.ledger.records.filter((r) => r !== record);
    await this.relink();
    await this.log("DELETE", record, new Date().toISOString());
    this.save();
  }

  async clear() {
    this.ledger = { records: [], events: [] };
    this.save();
  }

  async exportCsv(range: { from: string | null; to: string | null }, suggestedName: string) {
    await this.verify();
    const records = this.ledger.records.filter((r) => inRange(r, range));
    const { csv, rows } = journalCsv(records);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = suggestedName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    return { destination_path: suggestedName, documents_exported: records.length, journal_rows_written: rows };
  }
}
