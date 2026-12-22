import { formatCents, needsReview, totalsByCurrency, trialBalances } from "../ledger";
import type { LedgerRecord } from "../vault/types";
import { h, plural } from "./dom";

export interface TotalsViewProps {
  records: LedgerRecord[];
  periodLabel: string;
  onExport(): void;
  onReview(): void;
}

export function totalsView({ records, periodLabel, onExport, onReview }: TotalsViewProps): HTMLElement {
  if (records.length === 0) {
    return h("div", { class: "empty" }, h("h2", null, "Nothing to total"), h("p", null, "There are no records in this period."));
  }
  const unchecked = records.filter(needsReview).length;
  const vat = totalsByCurrency(records).filter((t) => t.tax > 0);

  return h(
    "div",
    { class: "document" },
    h(
      "section",
      { class: "export" },
      h(
        "div",
        null,
        h("h2", null, `Journal for ${periodLabel === "All dates" ? "all dates" : periodLabel}`),
        h("p", null, `${plural(records.length, "document")}, each written as balanced debit and credit lines.`),
        vat.length > 0 && h("p", null, `Recoverable VAT: ${vat.map((t) => `${formatCents(t.tax)} ${t.currency}`).join(", ")}.`),
        unchecked > 0 &&
          h("p", { class: "warning" }, `${plural(unchecked, "record")} still to check. `, h("button", { class: "link", onclick: onReview }, "Check now")),
      ),
      h("button", { class: "button primary", onclick: onExport }, "Export CSV"),
    ),
    trialBalances(records).map((balance) =>
      h(
        "table",
        { class: "sheet balance" },
        h("caption", null, `Trial balance in ${balance.currency}`),
        h(
          "thead",
          null,
          h("tr", null, h("th", { scope: "col" }, "Account"), h("th", { class: "count", scope: "col" }, "Documents"), h("th", { class: "amount margin", scope: "col" }, "Debit"), h("th", { class: "amount total", scope: "col" }, "Credit")),
        ),
        h(
          "tbody",
          null,
          balance.rows.map((row) =>
            h(
              "tr",
              null,
              h("td", null, h("span", { class: "code" }, row.code), row.name),
              h("td", { class: "count" }, row.documents),
              h("td", { class: "amount margin" }, row.debit > 0 ? formatCents(row.debit) : ""),
              h("td", { class: "amount total" }, row.credit > 0 ? formatCents(row.credit) : ""),
            ),
          ),
        ),
        h(
          "tfoot",
          null,
          h(
            "tr",
            null,
            h("th", { colspan: 2, scope: "row", class: "foot-label" }, "Total"),
            h("td", { class: "amount margin" }, h("span", { class: "closed" }, formatCents(balance.debit))),
            h("td", { class: "amount total" }, h("span", { class: "closed" }, formatCents(balance.credit))),
          ),
        ),
      ),
    ),
  );
}
