import { ACCOUNTS, NO_SOURCE, formatAmount, formatCents, journalLines, needsReview, parseAmount, toCents } from "../ledger";
import type { AuditEvent, Category, LedgerDocument, LedgerRecord, Source } from "../vault/types";
import { formatDay, h, toast } from "./dom";
import { describeEvent } from "./history-view";

export interface RecordPanelProps {
  record: LedgerRecord | null;
  /** The file behind a new record, when there is one. */
  source: Source | null;
  history: AuditEvent[];
  defaultCurrency: string;
  onSave(document: LedgerDocument): Promise<void>;
  onDelete(): void;
  onClose(): void;
}

export interface RecordPanel {
  element: HTMLElement;
  isDirty(): boolean;
}

/** The codes accepted by src-tauri/src/schema.rs, most likely first. */
const CURRENCIES = (
  "MAD EUR USD GBP AED ARS AUD BGN BHD BRL CAD CHF CLP CNY COP CZK DKK DZD EGP GHS HKD HUF IDR INR JOD JPY KES KRW KWD " +
  "MXN MYR NGN NOK NZD OMR PEN PHP PLN QAR RON SAR SEK SGD THB TND TRY TWD VND XAF XOF ZAR"
).split(" ");
const METHODS: [prefix: string, text: string][] = [
  ["MANUAL", "Entered by hand"],
  ["PDF_NATIVE", "Text in the PDF"],
  ["PDF_MINIMAL", "Text in the PDF"],
  ["PDF_SCANNED", "Text recognition on a scanned PDF"],
  ["OCR", "Text recognition on an image"],
];

export function recordPanel(props: RecordPanelProps): RecordPanel {
  const { record } = props;
  const doc = record?.document;
  const review = record !== null && needsReview(record);

  const vendor = h("input", { id: "vendor", autocomplete: "off", value: doc?.vendor_name ?? "" });
  const invoice = h("input", { id: "invoice", autocomplete: "off", value: doc?.invoice_number ?? "" });
  const date = h("input", { id: "date", type: "date", value: doc?.transaction_date ?? today() });
  const currency = h("select", { id: "currency" }, CURRENCIES.map((c) => h("option", { value: c }, c)));
  currency.value = doc?.currency ?? props.defaultCurrency;
  const category = h(
    "select",
    { id: "category" },
    Object.entries(ACCOUNTS).map(([key, a]) => h("option", { value: key }, `${a.code}  ${a.name}`)),
  );
  category.value = doc?.expense_category ?? "Other";
  const amountInput = (id: string, value: number | undefined) =>
    h("input", { id, class: "amount-input", inputmode: "decimal", autocomplete: "off", placeholder: "0.00", value: value === undefined ? "" : formatAmount(value) });
  const net = amountInput("net", doc?.net_amount);
  const tax = amountInput("tax", doc?.tax_amount);
  const total = amountInput("total", doc?.total_amount);
  const notes = h("textarea", { id: "notes", rows: 2, value: doc?.raw_notes ?? "" });

  const fields = { vendor, invoice, date, currency, category, net, tax, total, notes };
  const snapshot = () => Object.values(fields).map((f) => f.value).join("\u0000");
  const initial = snapshot();

  const journal = h("tbody");
  const problem = h("p", { class: "problem", role: "alert" });
  const save = h("button", { type: "submit", class: "button primary" }, saveLabel());

  function saveLabel() {
    if (!record) return "Add to ledger";
    return review ? "Confirm figures" : "Save changes";
  }

  // Net and tax drive the total; editing the total works backwards to the net.
  const amountOf = (input: HTMLInputElement) => (input.value.trim() === "" ? 0 : parseAmount(input.value));
  function balance(edited: HTMLInputElement) {
    const [n, t, sum] = [net, tax, total].map(amountOf);
    if (t === null) return;
    if (edited === total) {
      if (sum !== null && sum >= t) net.value = formatCents(toCents(sum) - toCents(t));
    } else if (n !== null) {
      total.value = formatCents(toCents(n) + toCents(t));
    }
  }

  function read(): LedgerDocument | string {
    const [n, t, sum] = [net, tax, total].map(amountOf);
    if (!vendor.value.trim()) return "Enter a vendor.";
    if (!date.value) return "Enter a date.";
    if (n === null || t === null || sum === null) return "Amounts can only contain numbers, such as 1,250.00.";
    if (sum <= 0) return "Enter the amount.";
    if (toCents(n) + toCents(t) !== toCents(sum)) return "Net and tax do not add up to the total.";
    return {
      vendor_name: vendor.value.trim(),
      invoice_number: invoice.value.trim() || null,
      transaction_date: date.value,
      currency: currency.value,
      net_amount: n,
      tax_amount: t,
      total_amount: sum,
      tax_rate_percent: null,
      expense_category: category.value as Category,
      // A person has now checked the figures.
      confidence_score: 1,
      raw_notes: notes.value.trim() || null,
    };
  }

  function refresh() {
    const current = read();
    const lines = journalLines({
      expense_category: category.value as Category,
      net_amount: amountOf(net) ?? 0,
      tax_amount: amountOf(tax) ?? 0,
      total_amount: amountOf(total) ?? 0,
    });
    journal.replaceChildren(
      ...lines.map((line) =>
        h(
          "tr",
          null,
          h("td", null, h("span", { class: "code" }, line.account.code), line.account.name),
          h("td", { class: "amount margin" }, line.side === "DEBIT" ? formatCents(line.cents) : ""),
          h("td", { class: "amount" }, line.side === "CREDIT" ? formatCents(line.cents) : ""),
        ),
      ),
    );
    save.disabled = record !== null && !review && snapshot() === initial;
    if (typeof current !== "string") problem.textContent = "";
  }

  const form = h(
    "form",
    {
      novalidate: true,
      oninput: (e: Event) => {
        if (e.target === net || e.target === tax || e.target === total) balance(e.target as HTMLInputElement);
        refresh();
      },
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const value = read();
        if (typeof value === "string") {
          problem.textContent = value;
          return;
        }
        save.disabled = true;
        try {
          await props.onSave(value);
        } finally {
          save.disabled = false;
        }
      },
    },
    field("Vendor", vendor),
    h("div", { class: "pair" }, field("Date", date), field("Invoice number", invoice)),
    h("div", { class: "account-row" }, field("Account", category), field("Currency", currency)),
    h("div", { class: "amounts" }, field("Net", net), field("Tax", tax), field("Total", total)),
    field("Notes", notes),
    h(
      "table",
      { class: "sheet journal" },
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Journal entry"), h("th", { class: "amount margin", scope: "col" }, "Debit"), h("th", { class: "amount", scope: "col" }, "Credit"))),
      journal,
    ),
    problem,
    h(
      "div",
      { class: "panel-actions" },
      save,
      record && h("button", { type: "button", class: "button quiet-danger", onclick: props.onDelete }, "Delete record"),
    ),
  );
  refresh();

  const element = h(
    "aside",
    { class: "panel", "aria-label": record ? `Record: ${record.document.vendor_name}` : "New record" },
    h(
      "header",
      null,
      h("h2", null, record ? record.document.vendor_name : "New record"),
      h("button", { type: "button", class: "button", onclick: props.onClose }, "Close"),
    ),
    review &&
      h("p", { class: "notice" }, `The reader was ${Math.round(record.document.confidence_score * 100)}% sure of this one. Compare it with ${record.source_file_name || "the document"}, then confirm.`),
    !record && props.source && h("p", { class: "notice plain" }, `For ${props.source.name}. Its fingerprint is saved with the record.`),
    form,
    record && provenance(record, props.history),
  );
  return { element, isDirty: () => snapshot() !== initial };
}

function field(label: string, control: HTMLElement) {
  return h("div", { class: "field" }, h("label", { for: control.id }, label), control);
}

function provenance(record: LedgerRecord, history: AuditEvent[]) {
  const method = METHODS.find(([prefix]) => record.extraction_method.startsWith(prefix))?.[1] ?? record.extraction_method;
  const hasSource = record.source_sha256 !== NO_SOURCE;
  return h(
    "section",
    { class: "provenance" },
    h("h3", null, "Where this came from"),
    h(
      "dl",
      null,
      h("dt", null, "Document"),
      h("dd", null, hasSource ? record.source_file_name : "None attached"),
      h("dt", null, "Read from"),
      h("dd", null, method),
      hasSource && [h("dt", null, "Document SHA-256"), h("dd", null, hashButton(record.source_sha256))],
      h("dt", null, "Record SHA-256"),
      h("dd", null, hashButton(record.chain_hash)),
    ),
    h("h3", null, "Changes"),
    h(
      "ul",
      { class: "changes" },
      history
        .filter((event) => event.record_id === record.record_id)
        .map((event) => h("li", null, h("time", { datetime: event.occurred_at_utc }, formatDay(event.occurred_at_utc)), h("span", null, describeEvent(event, history)))),
    ),
  );
}

export function hashButton(hash: string) {
  return h(
    "button",
    {
      type: "button",
      class: "hash",
      title: "Copy the full hash",
      onclick: () => navigator.clipboard.writeText(hash).then(() => toast("Hash copied"), () => toast("The hash could not be copied", true)),
    },
    `${hash.slice(0, 8)}…${hash.slice(-8)}`,
  );
}

function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
