import { ACCOUNTS, formatAmount, formatCents, monthLabel, needsReview, totalsByCurrency } from "../ledger";
import type { LedgerRecord } from "../vault/types";
import { h, plural } from "./dom";

export interface LedgerViewProps {
  records: LedgerRecord[];
  /** Whether the vault holds anything at all, before filters. */
  vaultIsEmpty: boolean;
  selectedId: string | null;
  onSelect(id: string): void;
  onAddDocuments(): void;
  onEnterByHand(): void;
  onClearFilters(): void;
}

export function ledgerView(props: LedgerViewProps): HTMLElement {
  if (props.vaultIsEmpty) {
    return h(
      "div",
      { class: "empty" },
      h("h2", null, "The ledger is empty"),
      h("p", null, "Drop invoices or receipts anywhere in this window, or enter one by hand."),
      h(
        "div",
        { class: "empty-actions" },
        h("button", { class: "button primary", onclick: props.onAddDocuments }, "Add documents"),
        h("button", { class: "button", onclick: props.onEnterByHand }, "Enter by hand"),
      ),
    );
  }
  if (props.records.length === 0) {
    return h(
      "div",
      { class: "empty" },
      h("h2", null, "No matching records"),
      h("p", null, "Nothing in the ledger matches these filters."),
      h("div", { class: "empty-actions" }, h("button", { class: "button", onclick: props.onClearFilters }, "Clear filters")),
    );
  }

  const sorted = [...props.records].sort((a, b) => b.document.transaction_date.localeCompare(a.document.transaction_date));
  const months = new Map<string, LedgerRecord[]>();
  for (const record of sorted) {
    const month = record.document.transaction_date.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), record]);
  }

  return h(
    "div",
    { class: "sheet-scroll" },
    h(
      "table",
      { class: "sheet ledger", onkeydown: moveBetweenRows },
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", { class: "day", scope: "col" }, "Day"),
          h("th", { scope: "col" }, "Vendor"),
          h("th", { class: "account", scope: "col" }, "Account"),
          h("th", { class: "currency", scope: "col" }, "Currency"),
          h("th", { class: "amount margin", scope: "col" }, "Net"),
          h("th", { class: "amount part", scope: "col" }, "Tax"),
          h("th", { class: "amount total", scope: "col" }, "Total"),
        ),
      ),
      [...months].map(([month, records]) =>
        h(
          "tbody",
          null,
          h("tr", { class: "month" }, h("th", { colspan: 2, scope: "rowgroup" }, monthLabel(month)), h("td", { class: "account" }), h("td", { class: "currency" }), h("td", { class: "margin" }), h("td", { class: "part" }), h("td", { class: "total" })),
          records.map((record) => row(record, props)),
        ),
      ),
      h(
        "tfoot",
        null,
        totalsByCurrency(props.records).map((total) =>
          h(
            "tr",
            null,
            h("th", { colspan: 2, scope: "row", class: "foot-label" }, `Total of ${plural(total.count, "record")}`),
            h("td", { class: "account" }),
            h("td", { class: "currency" }, total.currency),
            h("td", { class: "amount margin" }, formatCents(total.net)),
            h("td", { class: "amount part" }, formatCents(total.tax)),
            h("td", { class: "amount total" }, h("span", { class: "closed" }, formatCents(total.total))),
          ),
        ),
      ),
    ),
  );
}

function row(record: LedgerRecord, props: LedgerViewProps) {
  const doc = record.document;
  const account = ACCOUNTS[doc.expense_category];
  const selected = record.record_id === props.selectedId;
  return h(
    "tr",
    { class: selected ? "entry selected" : "entry", onclick: () => props.onSelect(record.record_id) },
    h("td", { class: "day" }, Number(doc.transaction_date.slice(8))),
    h(
      "td",
      { class: "vendor" },
      h("button", { class: "row-button", "aria-pressed": String(selected), "data-record": record.record_id }, doc.vendor_name),
      needsReview(record) && h("span", { class: "review-mark" }, "Check"),
      h("span", { class: "invoice" }, doc.invoice_number ?? "No invoice number"),
    ),
    h("td", { class: "account" }, h("span", { class: "code" }, account.code), account.name),
    h("td", { class: "currency" }, doc.currency),
    h("td", { class: "amount margin" }, formatAmount(doc.net_amount)),
    h("td", { class: "amount part" }, doc.tax_amount > 0 ? formatAmount(doc.tax_amount) : "–"),
    h("td", { class: "amount total" }, formatAmount(doc.total_amount)),
  );
}

function moveBetweenRows(event: KeyboardEvent) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(".row-button")];
  const next = buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus();
}
