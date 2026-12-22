import "@fontsource-variable/libre-franklin";
import "@fontsource/ibm-plex-mono/latin-400.css";
import { ALL_DATES, inRange, matchesSearch, needsReview, periodsIn, totalsByCurrency, type Period } from "./ledger";
import { codeOf, confirmAction, h, messageOf, plural, toast } from "./ui/dom";
import { historyView } from "./ui/history-view";
import { ledgerView } from "./ui/ledger-view";
import { recordPanel, type RecordPanel } from "./ui/record-panel";
import { totalsView } from "./ui/totals-view";
import type { AuditEvent, AuditReport, LedgerDocument, LedgerRecord, ReaderStatus, Source, Vault } from "./vault/types";
import type { Moments } from "./desk/moments";
import { setSound, soundOn } from "./desk/sound";
import { sampleLedger } from "./vault/sample";
import { WebVault } from "./vault/web-vault";

type View = "ledger" | "totals" | "history";
interface Job {
  source: Source;
  state: "waiting" | "reading" | "failed";
  tokens: number;
  message: string;
  /** Whether typing the figures in would solve it. */
  canEnter: boolean;
}

const VIEWS: [View, string][] = [["ledger", "Ledger"], ["totals", "Totals and export"], ["history", "History"]];

let vault: Vault;
let records: LedgerRecord[] = [];
let history: AuditEvent[] = [];
let report: AuditReport | null = null;
let tamperMessage: string | null = null;
let databasePath = "";
let reader: ReaderStatus = { state: "loading" };

let view: View = "ledger";
let period: Period = ALL_DATES;
let query = "";
let onlyReview = false;
let selectedId: string | null = null;
let panel: RecordPanel | null = null;
let jobs: Job[] = [];
let working = false;

const nav = h("nav", { "aria-label": "Sections" });
const status = h("div", { class: "status" });
const banner = h("div", { role: "alert" });
const title = h("h1");
const reviewToggle = h("button", { class: "button toggle", onclick: () => { onlyReview = !onlyReview; render(); } });
const search = h("input", {
  type: "search", placeholder: "Search", "aria-label": "Search vendor, invoice number, account or amount",
  oninput: () => { query = search.value.trim(); render(); },
});
const periodSelect = h("select", {
  "aria-label": "Period",
  onchange: () => { period = findPeriod(periodSelect.value); render(); },
});
const filters = h("div", { class: "filters" }, reviewToggle, search, periodSelect);
const content = h("main");
const side = h("div", { class: "side" });
const tray = h("section", { class: "tray", "aria-label": "Documents being added", "aria-live": "polite" });

const app = document.getElementById("app")!;
app.append(
  h("div", { class: "rail" }, h("p", { class: "brand" }, "VaultLedger"), nav, status),
  h(
    "div",
    { class: "work" },
    banner,
    h(
      "header",
      { class: "bar" },
      title,
      filters,
      h(
        "div",
        { class: "add" },
        h("button", { class: "button", onclick: () => openNew(null) }, "Enter by hand"),
        h("button", { class: "button primary", onclick: addDocuments }, "Add documents"),
      ),
    ),
    content,
    tray,
  ),
  side,
);

function findPeriod(id: string): Period {
  const { years, quarters, months } = periodsIn(records);
  return [...years, ...quarters, ...months].find((p) => p.id === id) ?? ALL_DATES;
}

const inPeriod = () => records.filter((r) => inRange(r, period));

function render() {
  const dated = inPeriod();
  const toCheck = dated.filter(needsReview).length;
  if (toCheck === 0) onlyReview = false;

  nav.replaceChildren(
    ...VIEWS.map(([id, label]) => h("button", { "aria-current": id === view ? "page" : undefined, onclick: () => goTo(id) }, label)),
  );
  title.textContent = VIEWS.find(([id]) => id === view)![1];
  filters.hidden = view === "history";
  search.hidden = view !== "ledger";
  reviewToggle.hidden = view !== "ledger" || toCheck === 0;
  reviewToggle.textContent = `${toCheck} to check`;
  reviewToggle.setAttribute("aria-pressed", String(onlyReview));

  const { years, quarters, months } = periodsIn(records);
  const group = (label: string, periods: Period[]) => h("optgroup", { label }, periods.map((p) => h("option", { value: p.id }, p.label)));
  periodSelect.replaceChildren(h("option", { value: "all" }, "All dates"), group("Months", months), group("Quarters", quarters), group("Years", years));
  periodSelect.value = period.id;

  banner.replaceChildren(
    ...(tamperMessage ? [h("div", { class: "tamper" }, h("strong", null, "The ledger was changed outside VaultLedger."), " ", tamperMessage, " Adding, editing and exporting are blocked.")] : []),
  );

  // Replacing the table must not lose the reader's place.
  const scrolled = content.querySelector(".sheet-scroll")?.scrollTop ?? 0;
  const focused = (document.activeElement as HTMLElement | null)?.dataset.record;
  content.replaceChildren(currentView(dated));
  const scroller = content.querySelector(".sheet-scroll");
  if (scroller) scroller.scrollTop = scrolled;
  if (focused) content.querySelector<HTMLElement>(`[data-record="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });

  renderStatus();
}

function currentView(dated: LedgerRecord[]): HTMLElement {
  if (view === "totals") {
    return totalsView({ records: dated, periodLabel: period.label, onExport: exportJournal, onReview: () => { onlyReview = true; void goTo("ledger"); } });
  }
  if (view === "history") {
    return historyView({
      history, report, databasePath, liveIds: new Set(records.map((r) => r.record_id)),
      onVerify: async () => { await refresh(); if (report) toast("Every record matches its history"); },
      onOpen: async (id) => { period = ALL_DATES; clearSearch(); if (await goTo("ledger")) await select(id); },
    });
  }
  return ledgerView({
    records: dated.filter((r) => (!onlyReview || needsReview(r)) && (!query || matchesSearch(r, query))),
    vaultIsEmpty: records.length === 0,
    selectedId,
    onSelect: select,
    onAddDocuments: addDocuments,
    onEnterByHand: () => openNew(null),
    onClearFilters: () => { period = ALL_DATES; clearSearch(); render(); },
  });
}

function clearSearch() {
  query = search.value = "";
  onlyReview = false;
}

function renderStatus() {
  status.replaceChildren(
    h("p", { class: tamperMessage ? "bad" : "good" }, tamperMessage ? "Ledger does not match its history" : report ? "Ledger matches its history" : "Checking the ledger"),
    ...readerNote(),
    ...(canShowDesk() ? [h("button", { class: "link", onclick: async () => { if (await mayLeavePanel()) { clearSearch(); view = "ledger"; setPanel(null); await showDesk(); } } }, "Back to the desk"), h("button", { class: "link", onclick: () => { setSound(!soundOn()); renderStatus(); } }, soundOn() ? "Turn sound off" : "Turn sound on")] : []),
  );
}

function readerNote(): HTMLElement[] {
  switch (reader.state) {
    case "loading":
      return [h("p", null, "Loading the document reader")];
    case "ready":
      return [h("p", null, "Document reader ready. Nothing leaves this computer.")];
    case "failed":
      return [h("p", { class: "bad" }, `The document reader did not start: ${reader.details}`)];
    case "missing_files":
      return [
        h(
          "details",
          null,
          h("summary", null, "Document reader not installed"),
          h("p", null, "You can still enter records by hand. To read documents, put these files in the folder below and restart."),
          h("ul", null, reader.files.map((file) => h("li", null, file))),
          h("p", { class: "path" }, reader.folder),
        ),
      ];
    case "browser":
      return [
        h("p", null, "Browser version with sample records. Your changes stay in this browser; reading documents needs the desktop app."),
        ...(vault.clear && records.length > 0 ? [h("button", { class: "link", onclick: clearLedger }, "Start with an empty ledger")] : []),
      ];
  }
}

async function refresh() {
  [records, history] = await Promise.all([vault.list(), vault.history()]);
  try {
    report = await vault.verify();
    tamperMessage = null;
  } catch (error) {
    report = null;
    if (codeOf(error) === "ERR_SQLITE_TAMPER_DETECTED") tamperMessage = messageOf(error);
    else toast(messageOf(error), true);
  }
  period = findPeriod(period.id);
  render();
}

/** Runs an action and reports a failure. Returns whether it succeeded. */
async function attempt(action: () => Promise<void>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    toast(messageOf(error), true);
    if (codeOf(error) === "ERR_SQLITE_TAMPER_DETECTED") await refresh();
    return false;
  }
}

async function mayLeavePanel(): Promise<boolean> {
  if (!panel?.isDirty()) return true;
  return confirmAction({ title: "Discard your changes?", body: "This record has changes that are not saved.", action: "Discard changes" });
}

function setPanel(next: RecordPanel | null, id: string | null = null) {
  panel = next;
  selectedId = id;
  side.replaceChildren(...(next ? [next.element] : []));
  document.body.classList.toggle("has-panel", next !== null);
  render();
}

async function closePanel() {
  if (!(await mayLeavePanel())) return;
  const id = selectedId;
  setPanel(null);
  if (id) content.querySelector<HTMLElement>(`[data-record="${CSS.escape(id)}"]`)?.focus();
}

async function goTo(next: View): Promise<boolean> {
  if (next !== view && !(await mayLeavePanel())) return false;
  if (next !== view) {
    view = next;
    setPanel(null);
  } else render();
  return true;
}

async function select(id: string) {
  if (id === selectedId || !(await mayLeavePanel())) return;
  showRecord(id);
}

function showRecord(id: string) {
  const record = records.find((r) => r.record_id === id);
  if (!record) return setPanel(null);
  setPanel(
    recordPanel({
      record, source: null, history, defaultCurrency: "",
      onSave: async (doc) => {
        await attempt(async () => {
          await vault.update(id, doc);
          const scrolled = panel?.element.scrollTop ?? 0;
          await refresh();
          showRecord(id);
          if (panel) panel.element.scrollTop = scrolled;
          if (needsReview(record)) stampPanel();
          toast(`Saved ${doc.vendor_name}`);
        });
      },
      onDelete: () => void deleteRecord(record),
      onClose: closePanel,
    }),
    id,
  );
}

async function openNew(source: Source | null, job?: Job) {
  if (!(await mayLeavePanel())) return;
  view = "ledger";
  const save = async (doc: LedgerDocument) => {
    await attempt(async () => {
      const record = await vault.create(doc, source);
      if (job) removeJob(job);
      await refresh();
      showRecord(record.record_id);
      slideIn(record);
      toast(`Added ${doc.vendor_name}`);
    });
  };
  setPanel(
    recordPanel({
      record: null, source, history, defaultCurrency: totalsByCurrency(records)[0]?.currency ?? "MAD",
      onSave: save, onDelete: () => {}, onClose: closePanel,
    }),
  );
  side.querySelector<HTMLInputElement>("#vendor")?.focus();
}

async function deleteRecord(record: LedgerRecord) {
  const { vendor_name, total_amount, currency } = record.document;
  const confirmed = await confirmAction({
    title: `Delete ${vendor_name}?`,
    body: `This takes ${total_amount.toFixed(2)} ${currency} out of the ledger. The history keeps a copy of the record.`,
    action: "Delete record",
  });
  if (!confirmed) return;
  await attempt(async () => {
    await vault.remove(record.record_id);
    if (panel && selectedId === record.record_id) play((m) => m.crumple(panel!.element, record.document));
    setPanel(null);
    await refresh();
    toast(`Deleted ${vendor_name}`);
  });
}

async function clearLedger() {
  const confirmed = await confirmAction({
    title: "Start with an empty ledger?",
    body: `This removes all ${plural(records.length, "record")} and the history from this browser. It cannot be undone.`,
    action: "Empty the ledger",
  });
  if (!confirmed) return;
  await vault.clear?.();
  setPanel(null);
  await refresh();
}

async function exportJournal() {
  const name = `journal-${period.id === "all" ? "all-dates" : period.id}.csv`;
  await attempt(async () => {
    const summary = await vault.exportCsv(period, name);
    if (summary) toast(`Exported ${plural(summary.journal_rows_written, "line")} from ${plural(summary.documents_exported, "document")} to ${summary.destination_path}`);
  });
}

async function addDocuments() {
  await attempt(async () => enqueue(await vault.pickDocuments()));
}

function enqueue(sources: Source[]) {
  if (sources.length === 0) return;
  jobs.push(...sources.map((source): Job => ({ source, state: "waiting", tokens: 0, message: "", canEnter: true })));
  renderTray();
  void work();
}

function removeJob(job: Job) {
  jobs = jobs.filter((j) => j !== job);
  renderTray();
}

// One document at a time: the model can only read one. Waits while the reader is loading.
async function work() {
  if (working || reader.state === "loading") return;
  working = true;
  const added: LedgerRecord[] = [];
  for (let job = jobs.find((j) => j.state === "waiting"); job; job = jobs.find((j) => j.state === "waiting")) {
    const current = job;
    current.state = "reading";
    renderTray();
    try {
      const record = await vault.extract(current.source, (tokens) => { current.tokens = tokens; renderTray(); });
      added.push(record);
      removeJob(current);
      await refresh();
      slideIn(record);
    } catch (error) {
      current.state = "failed";
      current.message = messageOf(error);
      current.canEnter = !["ERR_DUPLICATE_DOCUMENT", "ERR_IO_ACCESS", "ERR_SQLITE_TAMPER_DETECTED"].includes(codeOf(error));
      renderTray();
    }
  }
  working = false;

  if (added.length > 0) toast(`Added ${added.length === 1 ? added[0].document.vendor_name : plural(added.length, "document")}`);
  if (added.length === 1 && jobs.length === 0 && !panel) showRecord(added[0].record_id);
  if (added.length === 0 && jobs.length === 1 && jobs[0].canEnter && !panel) await openNew(jobs[0].source, jobs[0]);
}

function renderTray() {
  tray.hidden = jobs.length === 0;
  tray.replaceChildren(
    ...jobs.map((job) =>
      h(
        "div",
        { class: `job ${job.state}` },
        h("strong", null, job.source.name),
        h("span", null, job.state === "waiting" ? (reader.state === "loading" ? "Waiting for the document reader" : "Waiting") : job.state === "reading" ? (job.tokens > 0 ? `Working out the figures, ${plural(job.tokens, "token")}` : "Reading the text") : job.message),
        job.state === "failed" && job.canEnter && h("button", { class: "button", onclick: () => openNew(job.source, job) }, "Enter figures"),
        job.state !== "reading" && h("button", { class: "button", onclick: () => removeJob(job) }, "Dismiss"),
      ),
    ),
  );
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && panel && !document.querySelector("dialog[open]")) void closePanel();
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && view === "ledger") {
    event.preventDefault();
    search.focus();
    search.select();
  }
});

const DESK_SEEN = "vaultledger.desk-seen";
const canShowDesk = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;

let moments: Moments | null = null;

/** Gets the 3D moments ready while nothing else is going on. Without them the ledger works the same. */
function loadMoments() {
  setTimeout(async () => {
    if (moments || !canShowDesk()) return;
    try {
      moments = (await import("./desk/moments")).createMoments();
    } catch (error) {
      console.warn("The 3D moments are off:", messageOf(error));
    }
  }, 300);
}

/** Plays a moment for a change that is already saved. A failure here must not look like a failed save. */
function play(moment: (moments: Moments) => void) {
  if (!moments || !canShowDesk()) return;
  try {
    moment(moments);
  } catch (error) {
    console.warn("A 3D moment could not play:", messageOf(error));
  }
}

const rowOf = (id: string) => content.querySelector<HTMLElement>(`[data-record="${CSS.escape(id)}"]`)?.closest("tr") ?? null;

function isCovered(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  return !element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
}

/** Brings a new record's row into view and slides its receipt into it. */
function slideIn(record: LedgerRecord) {
  const id = record.record_id;
  const row = rowOf(id);
  if (row && isCovered(row)) row.scrollIntoView({ block: "center" });
  // On a phone the open record covers the ledger, so the receipt lands on that instead.
  const place = () => {
    const current = rowOf(id);
    if (current && !isCovered(current)) return current;
    return selectedId === id ? (panel?.element.querySelector("h2") ?? null) : null;
  };
  play((m) => m.add(record.document, () => place()?.getBoundingClientRect() ?? null, () => rowOf(id)?.classList.add("landed")));
}

/** Stamps the journal entry of the open record. */
function stampPanel() {
  const entry = panel?.element.querySelector<HTMLElement>(".journal");
  if (!entry) return;
  play((m) =>
    m.stamp(entry.getBoundingClientRect(), () => {
      entry.closest(".panel")?.classList.add("thumped");
      entry.parentElement?.insertBefore(h("div", { class: "checked-mark", "aria-hidden": "true" }, h("span", null, "Checked")), entry);
    }),
  );
}

/** The opening scene. Whatever goes wrong in it, the ledger is still there underneath. */
async function showDesk() {
  const openButton = h("button", { class: "button primary" }, "Open the ledger");
  const hint = h("p", { class: "desk-hint" });
  const sound = h("button", { class: "button", "aria-pressed": String(soundOn()), onclick: () => { setSound(!soundOn()); label(); } });
  const label = () => { sound.textContent = soundOn() ? "Sound on" : "Sound off"; sound.setAttribute("aria-pressed", String(soundOn())); };
  label();
  const stage = h("div", { class: "desk" }, h("div", { class: "desk-words" }, h("p", { class: "desk-title" }, "Throw your receipts at it."), hint, h("div", { class: "desk-actions" }, openButton, sound)));
  document.body.append(stage);
  document.body.classList.add("at-desk");
  app.inert = true;
  let dropped: LedgerRecord | undefined;
  try {
    const { openDesk } = await import("./desk/desk");
    localStorage.setItem(DESK_SEEN, "yes");
    // Receipts are samples. One only opens a record if that same sample is in the ledger.
    const recordFor = (doc: LedgerDocument) =>
      records.find((r) => reader.state === "browser" && r.document.vendor_name === doc.vendor_name && r.document.transaction_date === doc.transaction_date);
    const receipt = await openDesk({
      app, stage, openButton, hint,
      receipts: sampleLedger().map((entry) => entry.document),
      rowFor: (doc) => content.querySelector<HTMLElement>(`[data-record="${CSS.escape(recordFor(doc)?.record_id ?? "")}"]`)?.closest("tr") ?? null,
    });
    dropped = receipt ? recordFor(receipt) : undefined;
  } catch (error) {
    console.warn("The desk scene could not run:", messageOf(error));
  }
  stage.remove();
  document.body.classList.remove("at-desk");
  app.inert = false;
  if (dropped) showRecord(dropped.record_id);
}

async function start() {
  vault = "__TAURI_INTERNALS__" in window ? (await import("./vault/desktop-vault")).desktopVault : await WebVault.open(localStorage);
  vault.onReaderStatus((next) => {
    reader = next;
    renderStatus();
    renderTray();
    void work();
  });
  vault.onDrop((over) => document.body.classList.toggle("dropping", over), enqueue);
  const info = await vault.info();
  databasePath = info.database_path;
  // The reader may have finished loading, and said so, while this call was in flight.
  if (reader.state === "loading") reader = info.reader;
  renderTray();
  await refresh();
  // Visitors to the site came to look. People opening the desktop app came to work.
  if (canShowDesk() && (reader.state === "browser" || !localStorage.getItem(DESK_SEEN))) await showDesk();
  loadMoments();
}

start().catch((error) => {
  content.replaceChildren(h("div", { class: "empty" }, h("h2", null, "The ledger could not be opened"), h("p", null, messageOf(error))));
});
