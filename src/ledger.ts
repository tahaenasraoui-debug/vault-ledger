import type { Category, DateRange, LedgerDocument, LedgerRecord } from "./vault/types";

/** `gl` and `label` are written to the CSV and must match src-tauri/src/schema.rs. */
export const ACCOUNTS: Record<Category, { code: string; name: string; gl: string; label: string }> = {
  SoftwareAndSaaS: { code: "6110", name: "Software", gl: "6110-SAAS", label: "Software & Cloud Subscriptions" },
  HardwareAndEquipment: { code: "6120", name: "Equipment", gl: "6120-EQUIP", label: "Computer Hardware & Equipment" },
  OfficeSupplies: { code: "6130", name: "Office supplies", gl: "6130-SUPPLIES", label: "Office Supplies & Stationery" },
  TravelAndTransport: { code: "6210", name: "Travel", gl: "6210-TRAVEL", label: "Business Travel & Transport" },
  MealsAndEntertainment: { code: "6220", name: "Meals", gl: "6220-MEALS", label: "Meals & Client Entertainment" },
  ProfessionalServices: { code: "6310", name: "Professional fees", gl: "6310-PROFSERV", label: "Legal, Accounting & Consulting" },
  Utilities: { code: "6410", name: "Telecom and utilities", gl: "6410-UTIL", label: "Telecommunications & Utilities" },
  Other: { code: "6990", name: "Other", gl: "6990-MISC", label: "Miscellaneous Operating Expenses" },
};
export const TAX_ACCOUNT = { code: "2210", name: "Recoverable VAT", gl: "2210-VAT-INPUT", label: "Recoverable Input VAT / Sales Tax" };
export const PAYABLE_ACCOUNT = { code: "2000", name: "Accounts payable", gl: "2000-AP-CLEARING", label: "Accounts Payable / Freelance Clearing" };

/** Records read with less certainty than this are listed for review. */
export const REVIEW_BELOW = 0.8;
export const NO_SOURCE = "0".repeat(64);

export const needsReview = (record: LedgerRecord) => record.document.confidence_score < REVIEW_BELOW;
export const toCents = (amount: number) => Math.round(amount * 100);

const amountFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatCents = (cents: number) => amountFormat.format(cents / 100);
export const formatAmount = (amount: number) => amountFormat.format(amount);

/** Reads "1,234.50", "1 234,50" and "1234,5". Returns null when it is not an amount. */
export function parseAmount(raw: string): number | null {
  let text = raw.replace(/[\s\u00a0\u202f]/g, "");
  const decimal = Math.max(text.lastIndexOf(","), text.lastIndexOf("."));
  if (decimal >= 0) {
    const separator = text[decimal];
    const mixed = text.includes(",") && text.includes(".");
    const repeated = text.split(separator).length > 2;
    const thousands = !mixed && (repeated || (separator === "," && text.length - decimal - 1 === 3));
    text = thousands
      ? text.split(separator).join("")
      : `${text.slice(0, decimal).replace(/[.,]/g, "")}.${text.slice(decimal + 1)}`;
  }
  return /^\d+(\.\d{0,2})?$/.test(text) ? Number(text) : null;
}

export interface JournalLine {
  account: { code: string; name: string; gl: string; label: string };
  side: "DEBIT" | "CREDIT";
  cents: number;
}

/** The double entry for one document: expense and VAT debited, the payable credited. */
export function journalLines(
  doc: Pick<LedgerDocument, "expense_category" | "net_amount" | "tax_amount" | "total_amount">,
): JournalLine[] {
  const lines: JournalLine[] = [
    { account: ACCOUNTS[doc.expense_category], side: "DEBIT", cents: toCents(doc.net_amount) },
  ];
  if (doc.tax_amount > 0) lines.push({ account: TAX_ACCOUNT, side: "DEBIT", cents: toCents(doc.tax_amount) });
  lines.push({ account: PAYABLE_ACCOUNT, side: "CREDIT", cents: toCents(doc.total_amount) });
  return lines;
}

export interface CurrencyTotal {
  currency: string;
  count: number;
  net: number;
  tax: number;
  total: number;
}

/** Amounts in different currencies are never added together. */
export function totalsByCurrency(records: LedgerRecord[]): CurrencyTotal[] {
  const totals = new Map<string, CurrencyTotal>();
  for (const { document: doc } of records) {
    const entry = totals.get(doc.currency) ?? { currency: doc.currency, count: 0, net: 0, tax: 0, total: 0 };
    entry.count += 1;
    entry.net += toCents(doc.net_amount);
    entry.tax += toCents(doc.tax_amount);
    entry.total += toCents(doc.total_amount);
    totals.set(doc.currency, entry);
  }
  return [...totals.values()].sort((a, b) => b.count - a.count || a.currency.localeCompare(b.currency));
}

export interface TrialBalance {
  currency: string;
  rows: { code: string; name: string; documents: number; debit: number; credit: number }[];
  debit: number;
  credit: number;
}

export function trialBalances(records: LedgerRecord[]): TrialBalance[] {
  return totalsByCurrency(records).map(({ currency }) => {
    const rows = new Map<string, TrialBalance["rows"][number]>();
    let debit = 0;
    let credit = 0;
    for (const { document: doc } of records) {
      if (doc.currency !== currency) continue;
      for (const { account, side, cents } of journalLines(doc)) {
        const row = rows.get(account.code) ?? { code: account.code, name: account.name, documents: 0, debit: 0, credit: 0 };
        row.documents += 1;
        if (side === "DEBIT") {
          row.debit += cents;
          debit += cents;
        } else {
          row.credit += cents;
          credit += cents;
        }
        rows.set(account.code, row);
      }
    }
    // Expense accounts first, then VAT and payables, as they are posted.
    const order = (code: string) => (code.startsWith("6") ? code : `9${code === "2210" ? 0 : 1}`);
    return { currency, rows: [...rows.values()].sort((a, b) => order(a.code).localeCompare(order(b.code))), debit, credit };
  });
}

export interface Period extends DateRange {
  id: string;
  label: string;
}

export const ALL_DATES: Period = { id: "all", label: "All dates", from: null, to: null };

const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
export const monthLabel = (month: string) => monthFormat.format(new Date(`${month}-01T00:00:00Z`));
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);

/** Years, quarters and months that contain at least one record, newest first. */
export function periodsIn(records: LedgerRecord[]): { years: Period[]; quarters: Period[]; months: Period[] } {
  const months = [...new Set(records.map((r) => r.document.transaction_date.slice(0, 7)))].sort().reverse();
  const quarterOf = (month: string) => `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5)) / 3)}`;
  return {
    years: [...new Set(months.map((m) => m.slice(0, 4)))].map((y) => ({ id: y, label: y, from: `${y}-01-01`, to: `${y}-12-31` })),
    quarters: [...new Set(months.map(quarterOf))].map((id) => {
      const year = Number(id.slice(0, 4));
      const quarter = Number(id.slice(6));
      return {
        id,
        label: `Q${quarter} ${year}`,
        from: `${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`,
        to: lastDay(year, quarter * 3),
      };
    }),
    months: months.map((m) => ({
      id: m,
      label: monthLabel(m),
      from: `${m}-01`,
      to: lastDay(Number(m.slice(0, 4)), Number(m.slice(5))),
    })),
  };
}

export const inRange = (record: LedgerRecord, { from, to }: DateRange) =>
  (!from || record.document.transaction_date >= from) && (!to || record.document.transaction_date <= to);

export function matchesSearch(record: LedgerRecord, query: string): boolean {
  const doc = record.document;
  const account = ACCOUNTS[doc.expense_category];
  const text = [
    doc.vendor_name, doc.invoice_number, doc.currency, doc.transaction_date, doc.raw_notes,
    record.source_file_name, account.code, account.name, doc.total_amount.toFixed(2),
  ].join("\n").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

const csvField = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** The same columns, in the same order, as src-tauri/src/exporter.rs. */
export function journalCsv(records: LedgerRecord[]): { csv: string; rows: number } {
  const rows = [
    [
      "journal_entry_id", "record_id", "transaction_date", "vendor_name", "invoice_number", "gl_account_code",
      "gl_account_name", "entry_side", "currency", "debit_amount", "credit_amount", "tax_rate_percent",
      "confidence_score", "source_file_sha256", "row_audit_hash", "sqlite_chain_hash", "memo",
    ],
  ];
  records.forEach((record, index) => {
    const doc = record.document;
    const rate = (doc.tax_rate_percent ?? 0).toFixed(2);
    const note = doc.raw_notes ?? record.source_file_name;
    journalLines(doc).forEach(({ account, side, cents }, line) => {
      const memo = side === "CREDIT" ? "Total Payable" : account === TAX_ACCOUNT ? `Input Tax (${rate}%)` : "Net Expense";
      const amount = (cents / 100).toFixed(2);
      rows.push([
        `JE-${String(index + 1).padStart(5, "0")}-${line + 1}`, record.record_id, doc.transaction_date, doc.vendor_name,
        doc.invoice_number ?? "UNNUMBERED", account.gl, account.label, side, doc.currency,
        side === "DEBIT" ? amount : "0.00", side === "CREDIT" ? amount : "0.00", rate, doc.confidence_score.toFixed(2),
        record.source_sha256, record.row_audit_hash, record.chain_hash, `${memo} | ${note}`,
      ]);
    });
  });
  return { csv: rows.map((row) => row.map(csvField).join(",")).join("\n") + "\n", rows: rows.length - 1 };
}
