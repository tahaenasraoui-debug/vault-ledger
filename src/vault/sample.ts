import type { Category, LedgerDocument } from "./types";

interface SampleEntry {
  document: LedgerDocument;
  file: string | null;
  method: string;
  addedAt: string;
  correction?: Partial<LedgerDocument>;
  correctedAt?: string;
}

type Row = [date: string, vendor: string, invoice: string | null, category: Category, currency: string, net: number, tax: number, confidence: number, file: string | null];

// Invented vendors and amounts: a freelance studio in Casablanca, September to December 2026.
const ROWS: Row[] = [
  ["2026-09-02", "Atlas Fibre", "AF-260902", "Utilities", "MAD", 415, 83, 0.97, "atlas-fibre-sept.pdf"],
  ["2026-09-08", "Nordhost GmbH", "NH-118204", "SoftwareAndSaaS", "EUR", 48.6, 0, 0.95, "nordhost-118204.pdf"],
  ["2026-09-17", "Cabinet Benjelloun & Fils", "2026/0391", "ProfessionalServices", "MAD", 3500, 700, 0.92, "honoraires-0391.pdf"],
  ["2026-09-29", "Papeterie El Manar", null, "OfficeSupplies", "MAD", 312.5, 62.5, 0.84, "recu-el-manar.jpg"],
  ["2026-10-02", "Atlas Fibre", "AF-261002", "Utilities", "MAD", 415, 83, 0.97, "atlas-fibre-oct.pdf"],
  ["2026-10-08", "Nordhost GmbH", "NH-120077", "SoftwareAndSaaS", "EUR", 48.6, 0, 0.95, "nordhost-120077.pdf"],
  ["2026-10-14", "Rapide du Littoral", "RL-88231", "TravelAndTransport", "MAD", 254.55, 25.45, 0.88, "billet-rabat.pdf"],
  ["2026-10-21", "Écrans & Cie", "FC-7740", "HardwareAndEquipment", "MAD", 4290, 858, 0.93, "ecran-27-pouces.pdf"],
  ["2026-11-02", "Atlas Fibre", "AF-261102", "Utilities", "MAD", 415, 83, 0.98, "atlas-fibre-nov.pdf"],
  ["2026-11-06", "Table d'Anfa", null, "MealsAndEntertainment", "MAD", 436.36, 43.64, 0.71, "ticket-table-anfa.jpg"],
  ["2026-11-09", "Nordhost GmbH", "NH-121960", "SoftwareAndSaaS", "EUR", 54.2, 0, 0.96, "nordhost-121960.pdf"],
  ["2026-11-24", "Glyphwork Type Foundry", "GW-5531", "SoftwareAndSaaS", "USD", 180, 0, 0.94, "glyphwork-licence.pdf"],
  ["2026-12-02", "Atlas Fibre", "AF-261202", "Utilities", "MAD", 415, 83, 0.97, "atlas-fibre-dec.pdf"],
  ["2026-12-05", "Papeterie El Manar", null, "OfficeSupplies", "MAD", 158.33, 31.67, 0.58, "recu-manar-dec.jpg"],
  ["2026-12-10", "Studio Lahlou, traduction", "TL-0092", "ProfessionalServices", "MAD", 1800, 360, 1, null],
];

export const sampleLedger = (): SampleEntry[] =>
  ROWS.map(([date, vendor, invoice, category, currency, net, tax, confidence, file]) => ({
    file,
    method: !file ? "MANUAL" : file.endsWith(".jpg") ? "OCR_IMAGE (Jpeg)" : "PDF_NATIVE_STREAM",
    addedAt: `${date}T16:20:00.000Z`,
    document: {
      vendor_name: vendor,
      invoice_number: invoice,
      transaction_date: date,
      currency,
      net_amount: net,
      tax_amount: tax,
      total_amount: Math.round((net + tax) * 100) / 100,
      tax_rate_percent: null,
      expense_category: category,
      confidence_score: confidence,
      raw_notes: null,
    },
    // One entry was corrected after it was read, so the history has a change to show.
    ...(invoice === "RL-88231"
      ? { correction: { net_amount: 245.45, tax_amount: 24.55, total_amount: 270, confidence_score: 1 }, correctedAt: `${date}T16:41:00.000Z` }
      : {}),
  }));
