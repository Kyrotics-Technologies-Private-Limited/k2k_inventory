import type * as XLSX from "xlsx";

// The explicit all-history scope is understood by current servers. The full
// ISO date domain also satisfies older GSTR-1 servers that require both dates.
export const GSTR1_ALL_HISTORY_PARAMS = {
  scope: "all", startDate: "0001-01-01", endDate: "9999-12-31",
} as const;

export const GSTR1_FIELDS = ["buyerGstin", "partyName", "transactionType", "invoiceNo", "invoiceDate",
  "invoiceValue", "rate", "cessRate", "taxableValue", "reverseCharge",
  "igst", "cgst", "sgst", "cess", "placeOfSupply"] as const;
export const GSTR1_HEADERS = ["GSTIN/UIN", "Party Name", "Transaction Type", "Invoice No.",
  "Invoice Date", "Invoice Value", "Rate", "Cess Rate", "Taxable value", "Reverse Charge",
  "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount",
  "Place of Supply(Name of state)"];
export type GstRow = Record<(typeof GSTR1_FIELDS)[number], string | number> & { orderId?: string };
export interface Gstr1Report {
  seller: { name: string; gstin: string };
  rows: GstRow[];
  issues: { orderId: string; invoiceNo: string; invoiceDate: string; invoiceValue: number | null; reason: string; excluded: boolean }[];
  summary: { invoiceCount: number; invoiceValue: number; taxableValue: number; igst: number;
    cgst: number; sgst: number; cess: number; reviewCount: number; excludedCount: number };
}

export function getGstr1HeadingRows(report: Gstr1Report, period?: string) {
  return [
    ...(period === undefined ? [] : [["Period", period]]),
    ["1. GSTIN", report.seller.gstin],
    ["2.a Legal name of the registered person.", report.seller.name],
    ["2.b Trade name, if any", "Univillage"],
    ["3.a Aggregate turnover of the preceeding Financial Year", ""],
    ["3.b Aggregate turnover, April to June 2017", ""],
  ];
}

export function getGstr1RowValues(row: GstRow) {
  return GSTR1_FIELDS.map(field => field === "transactionType" ? "Sale" : row[field]);
}

export const GSTR1_MONEY_COLUMNS = [5, 8, 10, 11, 12, 13];

export function buildGstr1Worksheet(xlsx: typeof XLSX, report: Gstr1Report, period: string) {
  // Match the supplied sample: title in A1; metadata, table headers and
  // sales data begin in column B. No extra spacer between metadata and headers.
  const gstSheet = xlsx.utils.aoa_to_sheet([
    ["GSTR1 Report"],
    ...getGstr1HeadingRows(report, period).map(row => [null, ...row]),
    [null, ...GSTR1_HEADERS],
    ...report.rows.map(row => [null, ...getGstr1RowValues(row)]),
  ]);
  gstSheet["!cols"] = [3, 18, 25, 18, 22, 15, 17, 10, 12, 17, 17, 24, 22, 22, 16, 29].map(wch => ({ wch }));
  // Plain numbers, not formatted currency strings, for reliable reconciliation.
  for (let r = 8; r < 8 + report.rows.length; r++) {
    for (const c of GSTR1_MONEY_COLUMNS) {
      const cell = gstSheet[xlsx.utils.encode_cell({r, c: c + 1})];
      if (cell) cell.z = "0.00";
    }
  }
  return gstSheet;
}

export function appendGstr1Worksheets(xlsx: typeof XLSX, workbook: XLSX.WorkBook, report: Gstr1Report, period: string) {
  // Preserve both existing worksheet names with the same issued-invoice data.
  xlsx.utils.book_append_sheet(workbook, buildGstr1Worksheet(xlsx, report, period), "Sales Report");
  xlsx.utils.book_append_sheet(workbook, buildGstr1Worksheet(xlsx, report, period), "GSTR1 Report");

  const s = report.summary;
  const review = xlsx.utils.aoa_to_sheet([
    ["GSTR-1 reconciliation and review"],
    ["Sales Report and GSTR1 Report contain the same data. Invoice Value repeats per GST rate; do not sum that column or both worksheets."],
    ["Exported distinct invoice count", s.invoiceCount],
    ["Exported invoice value (each invoice counted once)", s.invoiceValue],
    ["Taxable value", s.taxableValue],
    ["Integrated tax", s.igst],
    ["Central tax", s.cgst],
    ["State/UT tax", s.sgst],
    ["Cess", s.cess],
    ["Review records", s.reviewCount],
    ["Excluded records (including unknown periods)", s.excludedCount],
    [],
    ["Order ID", "Invoice No.", "Invoice Date", "Invoice Value", "Disposition", "Issue"],
    ...report.issues.map(issue => [issue.orderId, issue.invoiceNo, issue.invoiceDate, issue.invoiceValue,
      issue.excluded ? "Excluded - review required" : "Included - review required", issue.reason]),
  ]);
  review["!cols"] = [{wch:54}, {wch:24}, {wch:15}, {wch:17}, {wch:30}, {wch:90}];
  xlsx.utils.book_append_sheet(workbook, review, "GST Review");
}
