import { describe, expect, it } from "vitest";
import type { LedgerDocument, LedgerRecord } from "./types";
import { WebVault, chainHash, rowHash } from "./web-vault";

const doc: LedgerDocument = {
  vendor_name: "Hetzner Online GmbH", invoice_number: "R0048213", transaction_date: "2026-10-07", currency: "EUR",
  net_amount: 100, tax_amount: 19, total_amount: 119, tax_rate_percent: 19, expense_category: "SoftwareAndSaaS",
  confidence_score: 1, raw_notes: null,
};

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
};

describe("hashing", () => {
  it("matches the vector asserted in src-tauri/src/schema.rs", async () => {
    const row = await rowHash(doc, "rec-1");
    expect(row).toBe("95454d3eee53bd2192d9eda7105f3e53471e7b918bd636889a493cb09f43ae6e");
    const record = { record_id: "rec-1", source_sha256: "a".repeat(64), ingested_at_utc: "2026-10-07T09:00:00Z", row_audit_hash: row };
    expect(await chainHash("0".repeat(64), record as LedgerRecord)).toBe(
      "0b5b1ee940c43ee11724e3c8c3ec773d635c7f11af738a38f315736d46cdbd69",
    );
  });
});

describe("WebVault", () => {
  it("stays verifiable through inserts, edits, deletions and reopening", async () => {
    const storage = memory();
    const vault = await WebVault.open(storage);
    const added = await vault.create(doc, null);
    await vault.update(added.record_id, { ...doc, net_amount: 200, total_amount: 219 });
    await vault.remove((await vault.list())[0].record_id);
    const report = await (await WebVault.open(storage)).verify();
    expect(report.active_records_verified).toBe((await vault.list()).length);
    expect((await vault.history()).slice(0, 3).map((e) => e.event_type)).toEqual(["DELETE", "UPDATE", "INSERT"]);
  });

  it.each([
    ["an edited amount", (l: any) => (l.records[0].document.net_amount += 1)],
    ["a removed last record", (l: any) => l.records.pop()],
    ["a rewritten history", (l: any) => (l.events[0].occurred_at_utc = "2020-01-01T00:00:00Z")],
  ])("detects %s and refuses to write", async (_, tamper) => {
    const storage = memory();
    await WebVault.open(storage);
    const [key, value] = [...storage.data][0];
    const ledger = JSON.parse(value);
    tamper(ledger);
    storage.setItem(key, JSON.stringify(ledger));
    const vault = await WebVault.open(storage);
    await expect(vault.verify()).rejects.toMatchObject({ code: "ERR_SQLITE_TAMPER_DETECTED" });
    await expect(vault.create(doc, null)).rejects.toMatchObject({ code: "ERR_SQLITE_TAMPER_DETECTED" });
  });

  it("rejects the same file twice and totals that do not add up", async () => {
    const vault = await WebVault.open(memory());
    const source = { name: "a.pdf", file: new File(["invoice"], "a.pdf") };
    await vault.create(doc, source);
    await expect(vault.create(doc, source)).rejects.toMatchObject({ code: "ERR_DUPLICATE_DOCUMENT" });
    await expect(vault.create({ ...doc, total_amount: 120 }, null)).rejects.toMatchObject({ code: "ERR_ACCOUNTING_INVARIANT" });
  });
});
