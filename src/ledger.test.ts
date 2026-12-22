import { describe, expect, it } from "vitest";
import { inRange, journalCsv, parseAmount, periodsIn, totalsByCurrency, trialBalances } from "./ledger";
import type { LedgerRecord } from "./vault/types";

const record = (date: string, currency: string, net: number, tax: number, vendor = "Vendor"): LedgerRecord => ({
  record_id: `id-${date}`,
  source_file_name: "a.pdf",
  source_sha256: "a".repeat(64),
  extraction_method: "MANUAL",
  ingested_at_utc: "2026-10-01T00:00:00Z",
  document: {
    vendor_name: vendor, invoice_number: null, transaction_date: date, currency, net_amount: net, tax_amount: tax,
    total_amount: net + tax, tax_rate_percent: 20, expense_category: "Utilities", confidence_score: 1, raw_notes: null,
  },
  row_audit_hash: "r", prev_chain_hash: "p", chain_hash: "c",
});

describe("parseAmount", () => {
  it.each([
    ["1234.5", 1234.5], ["1,234.50", 1234.5], ["1 234,50", 1234.5], ["1.234,50", 1234.5],
    ["12,5", 12.5], ["1,234", 1234], ["1,234,567", 1234567], ["0", 0],
  ])("reads %s", (raw, value) => expect(parseAmount(raw)).toBe(value));
  it.each(["", "abc", "-5", "1.234", "12.345,678"])("rejects %s", (raw) => expect(parseAmount(raw)).toBeNull());
});

describe("ledger totals", () => {
  const records = [record("2026-10-01", "MAD", 0.1, 0.2), record("2026-10-31", "MAD", 100, 20), record("2026-11-02", "EUR", 50, 0)];

  it("keeps currencies apart and adds in cents", () => {
    expect(totalsByCurrency(records)).toEqual([
      { currency: "MAD", count: 2, net: 10010, tax: 2020, total: 12030 },
      { currency: "EUR", count: 1, net: 5000, tax: 0, total: 5000 },
    ]);
  });

  it("balances every currency", () => {
    for (const balance of trialBalances(records)) expect(balance.debit).toBe(balance.credit);
    expect(trialBalances(records)[0].rows.map((r) => r.code)).toEqual(["6410", "2210", "2000"]);
  });

  it("offers only periods that hold records, including the last day", () => {
    const { months, quarters } = periodsIn(records);
    expect(months.map((m) => m.id)).toEqual(["2026-11", "2026-10"]);
    expect(quarters).toEqual([{ id: "2026-Q4", label: "Q4 2026", from: "2026-10-01", to: "2026-12-31" }]);
    expect(records.filter((r) => inRange(r, months[1]))).toHaveLength(2);
  });

  it("writes one CSV row per journal line and quotes commas", () => {
    const { csv, rows } = journalCsv([record("2026-10-01", "MAD", 100, 20, "Lahlou, traduction"), record("2026-10-02", "MAD", 5, 0)]);
    expect(rows).toBe(5);
    expect(csv.split("\n")[1]).toContain('JE-00001-1,id-2026-10-01,2026-10-01,"Lahlou, traduction",UNNUMBERED,6410-UTIL');
  });
});
