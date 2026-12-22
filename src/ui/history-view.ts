import { ACCOUNTS, formatAmount } from "../ledger";
import type { AuditEvent, AuditReport, LedgerDocument } from "../vault/types";
import { formatDay, formatTime, h, plural } from "./dom";
import { hashButton } from "./record-panel";

const VERBS = { INSERT: "Added", UPDATE: "Changed", DELETE: "Deleted" } as const;
const FIELDS: [name: string, read: (doc: LedgerDocument) => string][] = [
  ["vendor", (d) => d.vendor_name],
  ["date", (d) => d.transaction_date],
  ["invoice number", (d) => d.invoice_number ?? "none"],
  ["account", (d) => ACCOUNTS[d.expense_category].name],
  ["currency", (d) => d.currency],
  ["net", (d) => formatAmount(d.net_amount)],
  ["tax", (d) => formatAmount(d.tax_amount)],
  ["total", (d) => formatAmount(d.total_amount)],
  ["notes", (d) => d.raw_notes ?? "none"],
];

/** `history` is newest first. */
export function describeEvent(event: AuditEvent, history: AuditEvent[]): string {
  const doc = event.snapshot.document;
  if (event.event_type !== "UPDATE") return `${VERBS[event.event_type]} at ${formatAmount(doc.total_amount)} ${doc.currency}`;
  const before = history.find((e) => e.record_id === event.record_id && e.event_id < event.event_id)?.snapshot.document;
  const changes = before
    ? FIELDS.filter(([, read]) => read(before) !== read(doc)).map(([name, read]) => `${name} from ${read(before)} to ${read(doc)}`)
    : [];
  return changes.length > 0 ? `Changed ${changes.join(", ")}` : "Figures confirmed";
}

export interface HistoryViewProps {
  history: AuditEvent[];
  report: AuditReport | null;
  databasePath: string;
  liveIds: Set<string>;
  onVerify(): void;
  onOpen(id: string): void;
}

export function historyView(props: HistoryViewProps): HTMLElement {
  const days = new Map<string, AuditEvent[]>();
  for (const event of props.history) {
    const day = formatDay(event.occurred_at_utc);
    days.set(day, [...(days.get(day) ?? []), event]);
  }

  return h(
    "div",
    { class: "document" },
    h(
      "section",
      { class: "verification" },
      h(
        "div",
        null,
        h("h2", null, props.report ? "Every record matches its history" : "The ledger does not match its history"),
        h(
          "p",
          null,
          props.report
            ? `${plural(props.report.active_records_verified, "record")} and ${plural(props.report.audit_events_verified, "change")} checked at ${formatTime(props.report.verified_at_utc)}.`
            : "Something changed the ledger outside VaultLedger. Adding, editing and exporting are blocked. Restore the ledger file from a backup.",
        ),
      ),
      h("button", { class: "button", onclick: props.onVerify }, "Check again"),
      h(
        "dl",
        null,
        h("dt", null, "Stored in"),
        h("dd", { class: "path" }, props.databasePath),
        props.report && [
          h("dt", null, "Latest record"),
          h("dd", null, hashButton(props.report.head_chain_hash)),
          h("dt", null, "Latest change"),
          h("dd", null, hashButton(props.report.head_event_hash)),
        ],
      ),
    ),
    days.size === 0 && h("p", { class: "muted" }, "Changes appear here once the ledger has a record."),
    [...days].map(([day, events]) =>
      h(
        "section",
        { class: "history-day" },
        h("h3", null, day),
        h(
          "ul",
          null,
          events.map((event) => {
            const name = event.snapshot.document.vendor_name;
            return h(
              "li",
              null,
              h("time", { datetime: event.occurred_at_utc }, formatTime(event.occurred_at_utc)),
              props.liveIds.has(event.record_id)
                ? h("button", { class: "link", onclick: () => props.onOpen(event.record_id) }, name)
                : h("span", { class: "gone" }, name),
              h("span", null, describeEvent(event, props.history)),
            );
          }),
        ),
      ),
    ),
  );
}
