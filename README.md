# VaultLedger

A desktop ledger for invoices and receipts that never sends them anywhere. Drop in a PDF or a photo: a language model on your own computer reads the vendor, date and amounts, you check anything it was unsure of, and the result is exported as a balanced double-entry CSV.

![The ledger, with one record open for checking](docs/assets/desktop.png)

[Try it in your browser](https://tahaenasraoui-debug.github.io/vault-ledger/). The browser version is a working ledger with sample records, but it cannot read documents. That needs the desktop app.

## What it does

* **Add documents** by dropping them on the window or picking several at once. They are read one after another, and the same file cannot be added twice.
* **Enter records by hand**, with or without a file attached. This works even when the models are not installed.
* **Check what the model was unsure of.** Records read with less than 80% confidence are marked until you confirm the figures.
* **See the entry before it is posted.** Net and tax add up to the total as you type, next to the debit and credit lines they produce.
* **Total and export a month, quarter or year.** Each currency gets its own trial balance; currencies are never added together.
* **Look back at every change.** The history keeps each addition, correction and deletion, and shows what changed.

| Totals and export | Dark mode | Narrow window |
| --- | --- | --- |
| ![Trial balance for each currency](docs/assets/totals.png) | ![The ledger in dark mode](docs/assets/dark.png) | ![The ledger at phone width](docs/assets/mobile.png) |

## How tampering is detected

Each record is hashed together with the one before it, and each change is added to a second chain that is never rewritten. VaultLedger checks both when it starts and before every write or export. It also replays the history and compares the result with the ledger, so a row removed directly from the database is noticed too. If anything does not match, the ledger still opens for reading, but adding, editing and exporting are blocked.

This detects changes made by someone who edits the database file. It does not stop someone who also recomputes every hash: the chain is not signed with a key.

## No network access

* `src-tauri/build.rs` fails the build if an HTTP client crate (`reqwest`, `curl`, `hyper`, `ureq` and others) is added as a dependency.
* `reqwest` and `hyper` do appear in `Cargo.lock`, as mobile-only dependencies of Tauri. They are not compiled into the desktop app; check with `cargo tree -i reqwest`.
* The content security policy blocks every external origin. The only plugin is the system open and save dialog.
* The Rust code is compiled with `#![forbid(unsafe_code)]`.

## How it works

```mermaid
flowchart LR
    subgraph Input ["1. Document Ingestion"]
        A["PDF / Receipt Image"] --> B{"Selectable Text?"}
        B -- "Yes (>=24 chars)" --> C["lopdf Native Stream"]
        B -- "No (Scanned/Photo)" --> D["Contrast Stretch + Pure-Rust OCR (ocrs/rten)"]
    end

    subgraph Inference ["2. On-Device AI & Math Engine"]
        C & D --> E["Gemma 2B Instruct (Q4_K_M GGUF)"]
        E --> F["Balanced-Brace JSON State Machine"]
        F --> G["Accounting Reconciler (Net + Tax == Total)"]
    end

    subgraph Storage ["3. Cryptographic Persistence"]
        G --> H[("SQLite WAL Vault (Integer Cents)")]
        H --> I["SHA-256 Active & Audit Hash Chains"]
        I --> J["Atomic Double-Entry CSV Exporter"]
    end

```

## Subsystems

| Subsystem | Technical Implementation | Behavior |
| --- | --- | --- |
| **Hybrid Document Ingestion** | `lopdf` + `image` + `ocrs` (`rten` neural weights) | Extracts native PDF text in milliseconds; automatically falls back to contrast-enhanced offline OCR for scanned receipts. |
| **Embedded GGUF Inference** | `candle-core` + `candle-transformers` | Runs quantized **Gemma 2B Instruct** locally on CPU/Metal/CUDA with real-time token streaming over Tauri v2 events. |
| **Deterministic Accounting Math** | `schemars` + Fixed-Point Integer Cents (`i64`) | Enforces ISO-8601 dates, ISO-4217 currencies (`MAD`, `USD`, `EUR`, etc.), and reconciles `net + tax == total` without IEEE-754 float drift. |
| **Tamper-Evident SQLite Vault** | `rusqlite` (WAL mode) + `sha2` | Every row is cryptographically chained (`prev_chain_hash -> chain_hash`) alongside an append-only `ledger_audit_events` log. Edits made outside the app are reported and block further writes. |
| **Double-Entry Tax Exporter** | `csv` + Atomic Temp-Write & `sync_all` | Expands each invoice into balanced **DEBIT** (Expense GL + `2210-VAT-INPUT`) and **CREDIT** (`2000-AP-CLEARING`) journal rows and verifies the trial balance before atomic file rename. |

## General Ledger Account Mapping

Every extracted invoice is automatically classified into a standard General Ledger chart-of-accounts code and expanded into balanced double-entry legs upon export:

* **`6110-SAAS`** — Software & Cloud Subscriptions (`SoftwareAndSaaS`)
* **`6120-EQUIP`** — Computer Hardware & Equipment (`HardwareAndEquipment`)
* **`6130-SUPPLIES`** — Office Supplies & Stationery (`OfficeSupplies`)
* **`6210-TRAVEL`** — Business Travel & Transport (`TravelAndTransport`)
* **`6220-MEALS`** — Meals & Client Entertainment (`MealsAndEntertainment`)
* **`6310-PROFSERV`** — Legal, Accounting & Consulting (`ProfessionalServices`)
* **`6410-UTIL`** — Telecommunications & Utilities (`Utilities`)
* **`6990-MISC`** — Miscellaneous Operating Expenses (`Other`)
* **`2210-VAT-INPUT`** — Recoverable Input VAT / Sales Tax *(Auto-generated Debit leg when `tax_amount > 0`)*
* **`2000-AP-CLEARING`** — Accounts Payable / Freelance Clearing *(Auto-generated Credit leg for `total_amount`)*

## Repository Structure

```text
vault-ledger/
├── index.html                  # Frontend HTML entrypoint
├── package.json                # Vite + TypeScript + Tauri v2 CLI scripts
├── tsconfig.json               # Strict TypeScript compiler configuration
├── vite.config.ts              # Vite bundler config
├── src/
│   ├── main.ts                 # App state, navigation and the document queue
│   ├── ledger.ts               # Accounts, totals, periods, journal lines and CSV
│   ├── styles.css              # Design tokens and layout
│   ├── ui/                     # Ledger, record, totals and history views
│   └── vault/                  # The desktop (Tauri) and browser (localStorage) vaults
└── src-tauri/
    ├── Cargo.toml              # Pure-Rust dependency manifest (#![forbid(unsafe_code)])
    ├── build.rs                # Compile-time air-gap enforcement gate
    ├── tauri.conf.json         # Strict CSP & bundled local resource configuration
    ├── capabilities/
    │   └── airgap.json         # Zero-network Tauri v2 permission capability
    ├── resources/
    │   ├── models/             # Local Gemma 2B Q4_K_M GGUF & tokenizer.json
    │   └── ocr/                # Local text-detection.rten & text-recognition.rten
    └── src/
        ├── main.rs             # Binary entrypoint
        ├── lib.rs              # Multi-threaded async Tauri v2 IPC command handlers
        ├── error.rs            # Explicit thiserror hierarchy & IPC diagnostic serialization
        ├── schema.rs           # ExtractedDocument, GL codes, math reconciler & SHA-256 digests
        ├── ingestion.rs        # PDF stream parser, contrast preprocessor & pure-Rust OCR fallback
        ├── inference.rs        # Quantized Gemma 2B GGUF runner & balanced-brace JSON parser
        ├── storage.rs          # WAL SQLite store & cryptographic SHA-256 chain verifier
        └── exporter.rs         # Atomic double-entry CSV generator with trial-balance check

```

## Getting Started

### 1. Prerequisites

Ensure you have **Rust (1.82+)** and **Node.js (18+)** installed.

* **Arch Linux system dependencies:**

```bash
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg nodejs npm rustup
rustup default stable
```

* **Clone the repository:**

```bash
git clone https://github.com/tahaenasraoui-debug/vault-ledger.git
cd vault-ledger
```

### 2. Download & Place Required Local Model Files

Because model weights are large and gitignored, they are not in the repository. The app starts without them, and you can enter records by hand, but reading documents needs all **4 files** under `src-tauri/resources/`. Release bundles require them. An installed app also looks in its own data folder, which it shows in the sidebar when a file is missing.

| Required Path | Description & Source |
| --- | --- |
| `src-tauri/resources/models/gemma-2b-it-q4_k_m.gguf` | Quantized **Gemma** Instruct GGUF (`Q4_K_M`, loaded via Candle's `quantized_gemma3` GGUF runner). Obtain a compatible `Q4_K_M` Gemma GGUF from Hugging Face (after accepting Google's Gemma Terms of Use) and save it under this exact filename. |
| `src-tauri/resources/models/tokenizer.json` | Hugging Face fast tokenizer (`tokenizer.json`) from [`google/gemma-2b-it`](https://huggingface.co/google/gemma-2b-it). |
| `src-tauri/resources/ocr/text-detection.rten` | Offline OCR text-detection model from [`ocrs`](https://github.com/robertknight/ocrs). |
| `src-tauri/resources/ocr/text-recognition.rten` | Offline OCR text-recognition model from [`ocrs`](https://github.com/robertknight/ocrs). |

Create the directories and fetch the two `ocrs` OCR models:

```bash
mkdir -p src-tauri/resources/models src-tauri/resources/ocr

curl -fL -o src-tauri/resources/ocr/text-detection.rten \
  https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.rten

curl -fL -o src-tauri/resources/ocr/text-recognition.rten \
  https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.rten
```

Then place `gemma-2b-it-q4_k_m.gguf` and `tokenizer.json` inside `src-tauri/resources/models/`.

> **Note:** To preview the UI in a browser without downloading the local models, run `npm ci && npm run dev` — outside Tauri, `src/vault/web-vault.ts` keeps a ledger in the browser, starting with sample records.

### 3. Run in Development Mode

```bash
npm ci
npm run tauri dev
```

### 4. Build Production Desktop Bundle

```bash
npm run tauri build
```

## Contributing

Contributions, bug reports, and feature suggestions are welcome. For larger changes or new features, please open an issue first to discuss the approach before writing code.

1. Fork the repository and create a branch from `main` (e.g., `git checkout -b fix/short-description` or `feat/short-description`).
2. Keep pull requests focused on a single change and follow the existing code style.
3. Run the local checks before opening a PR:

   ```bash
   npm test
   npx tsc --noEmit
   npm run build
   (cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test)
   ```

4. Open a Pull Request describing what changed and why (include a screenshot or GIF for UI changes, and link any related issue).

Preserve the air-gap guarantee (no outbound network calls or telemetry) and never commit model weights or real financial documents.

When reporting bugs, please include steps to reproduce, expected vs. actual behavior, and your environment details (OS, Node.js, and Rust toolchain version).

## License

Distributed under the MIT License. See [LICENSE](LICENSE) for details.
