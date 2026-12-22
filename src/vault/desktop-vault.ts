import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { ExportSummary, ReaderStatus, Source, Vault } from "./types";

const toSource = (path: string): Source => ({ path, name: path.split(/[\\/]/).pop() ?? path });

let onTokens: (tokens: number) => void = () => {};
void listen<{ tokens_generated: number }>("vault://inference-progress", (e) => onTokens(e.payload.tokens_generated));

export const desktopVault: Vault = {
  info: () => invoke("get_vault_info"),
  onReaderStatus: (listener) => void listen<ReaderStatus>("vault://reader-status", (e) => listener(e.payload)),
  list: () => invoke("list_ledger_records"),
  history: () => invoke("list_audit_events"),
  verify: () => invoke("verify_ledger_audit_chain"),

  async pickDocuments() {
    const paths = await open({
      multiple: true,
      title: "Add documents",
      filters: [{ name: "Invoices and receipts", extensions: ["pdf", "png", "jpg", "jpeg", "tif", "tiff", "webp"] }],
    });
    return (paths ?? []).map(toSource);
  },

  onDrop(hover, drop) {
    void getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "drop") {
        hover(false);
        drop(payload.paths.map(toSource));
      } else {
        hover(payload.type !== "leave");
      }
    });
  },

  extract(source, onProgress) {
    onTokens = onProgress;
    return invoke("ingest_and_extract_document", { filePath: source.path });
  },

  create: (document, source) => invoke("create_manual_record", { document, sourcePath: source?.path ?? null }),
  update: (recordId, updatedDocument) => invoke("update_ledger_record", { recordId, updatedDocument }),
  remove: async (recordId) => void (await invoke("delete_ledger_record", { recordId })),

  async exportCsv({ from, to }, suggestedName) {
    const destinationPath = await save({
      title: "Export journal",
      defaultPath: suggestedName,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    return destinationPath ? invoke<ExportSummary>("export_double_entry_csv", { destinationPath, from, to }) : null;
  },
};
