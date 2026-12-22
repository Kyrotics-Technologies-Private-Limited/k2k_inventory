import { isAxiosError } from "axios";
import api from "./api";

export const vendorRoles = ["Farmer", "Aggregator", "Local Supplier"];
export const businessTypes = [
  "Other",
  "Trust / Society",
  "Self Help Group (SHG)",
  "Farmer Producer Organisation (FPO)",
  "Cooperative Society",
  "Sole Proprietorship",
  "Partnership Firm",
  "LLP",
  "Public Limited Company",
  "Private Limited Company",
];
export const receiptUnitOptions = [
  { value: "kg", label: "Kg" },
  { value: "g", label: "g" },
  { value: "litres", label: "Litres" },
  { value: "ml", label: "ml" },
  { value: "pieces", label: "Pieces" },
  { value: "packs", label: "Packs" },
  { value: "cases", label: "Cases" },
] as const;
export const receiptUnits = receiptUnitOptions.map(option => option.value);
export const paymentStatuses = ["Pending", "Partial", "Paid"] as const;
export type PaymentStatus = (typeof paymentStatuses)[number];
export type PaymentMode = "Online" | "Offline";
export const gstModes = ["Including GST", "Excluding GST", "GST Not Applicable"] as const;
export type GstMode = (typeof gstModes)[number];

export interface VendorSummary {
  id: string;
  name: string;
  businessType?: string;
  category: "Individual/Unregistered" | "Business" | "Individual";
  phone: string;
  role?: string;
  disabled?: boolean;
}

export interface Vendor extends VendorSummary {
  proprietorName?: string;
  registrationNumber?: string;
  contactName: string;
  email: string;
  address?: string;
  addressLine?: string;
  village?: string;
  postOffice?: string;
  policeStation?: string;
  district?: string;
  state?: string;
  pincode?: string;
  pan: string;
  aadharNumber: string;
  gstRegistered?: "Yes" | "No" | "Not provided" | "";
  gstin?: string;
  fssaiNumber?: string;
  fssaiExpiry?: string;
  certificateName?: string;
}

export interface VendorExportRow extends Vendor {
  procurementCount: number;
  totalProcurementCost: number;
  totalPaidAmount: number;
  totalBalanceDue: number;
}

export interface ProcurementExportRow extends VendorReceipt {
  vendorDetails?: Vendor | null;
}

export interface ReceiptItem {
  product: string;
  productId?: string;
  quantity: number;
  unit: string;
  ratePerUnit?: number;
  batch?: string;
  packedDate?: string;
  expiryDate?: string;
  rejectedQuantity?: number;
  rejectionReason?: string;
}

export interface ProcurementPayment {
  id: string;
  paidDate: string;
  amount: number;
  paymentMode: PaymentMode | "";
  transactionId?: string;
  notes?: string;
  attachmentName?: string;
  recordedBy?: string;
  recordedAt?: string;
  isInitial?: boolean;
}

export interface VendorReceipt {
  id: string;
  revision?: number;
  vendorId?: string;
  vendorName?: string;
  vendorCategory?: VendorSummary["category"];
  receivedDate: string;
  reference?: string;
  transactionId?: string;
  notes?: string;
  attachmentName?: string;
  product?: string;
  productId?: string;
  quantity?: number;
  unit?: string;
  ratePerUnit?: number;
  transportationCost?: number;
  gstMode?: GstMode;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  gstAmount?: number;
  purchaseAmount?: number;
  totalCost?: number;
  paymentStatus?: PaymentStatus;
  paymentMode?: PaymentMode | "";
  paidAmount?: number;
  balanceDue?: number;
  payments?: ProcurementPayment[];
  items: ReceiptItem[];
}

export const vendorApiPath = "/admin/vendors";
export const procurementApiPath = "/admin/procurements";
export const vendorPath = (id: string) => `${vendorApiPath}/${encodeURIComponent(id)}`;
export const procurementPath = (id: string) => `${procurementApiPath}/${encodeURIComponent(id)}`;
export const paymentAttachmentPath = (procurementId: string, paymentId: string) =>
  `${procurementPath(procurementId)}/payments/${encodeURIComponent(paymentId)}/attachment`;

export function vendorError(error: unknown, fallback: string) {
  if (isAxiosError<{ error?: string }>(error)) return error.response?.data?.error || fallback;
  return error instanceof Error ? error.message : fallback;
}

export async function readVendorAttachment(file: FormDataEntryValue | null) {
  if (!(file instanceof File) || !file.name) return undefined;
  if (!file.size || file.size > 512 * 1024) throw new Error("Upload a PDF, PNG, or JPEG up to 512 KB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { name: file.name, base64: btoa(binary) };
}

export async function downloadVendorAttachment(path: string, name: string) {
  const { data } = await api.get<Blob>(path, { responseType: "blob" });
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function vendorExcelColumns(vendor?: Partial<Vendor> | null) {
  const category = vendor?.category === "Business" ? "Business" : vendor?.category ? "Individual/Unregistered" : "";
  const business = category === "Business";
  return {
    "Vendor Status": vendor ? (vendor.disabled ? "Disabled" : "Active") : "",
    "Vendor Category": category,
    "Vendor / Legal Business Name": vendor?.name ?? "",
    "Business Type": business ? (vendor?.businessType ?? "") : "",
    "Registration No./ CIN": business ? (vendor?.registrationNumber ?? "") : "",
    "Proprietor Name": business ? (vendor?.proprietorName ?? "") : "",
    "Contact Person": business ? (vendor?.contactName ?? "") : "",
    "Supplier Role": !business ? (vendor?.role ?? "") : "",
    "Phone Number": vendor?.phone ?? "",
    "Email": vendor?.email ?? "",
    "Full Address": vendor?.address ?? "",
    "Street / Landmark": vendor?.addressLine ?? "",
    "Village / Town": vendor?.village ?? "",
    "P.O. (Post Office)": vendor?.postOffice ?? "",
    "P.S. (Police Station)": vendor?.policeStation ?? "",
    "District": vendor?.district ?? "",
    "State": vendor?.state ?? "",
    "PIN Code": vendor?.pincode ?? "",
    "PAN": vendor?.pan ?? "",
    "Aadhaar Number": vendor?.aadharNumber ?? "",
    "GST Registered": business ? (vendor?.gstRegistered ?? "") : "",
    "GSTIN": business ? (vendor?.gstin ?? "") : "",
    "FSSAI Number": business ? (vendor?.fssaiNumber ?? "") : "",
    "FSSAI Validity Date": business ? (vendor?.fssaiExpiry ?? "") : "",
    "FSSAI Certificate": business ? (vendor?.certificateName ?? "") : "",
  };
}

export function procurementExcelColumns(entry: VendorReceipt) {
  const item = entry.items?.[0];
  const payments = entry.payments ?? [];
  const hasCost = entry.totalCost != null;
  const paidAmount = hasCost
    ? (entry.paidAmount ?? (entry.paymentStatus === "Paid" ? entry.totalCost! : 0))
    : "";
  const balanceDue = hasCost
    ? (entry.balanceDue ?? (entry.paymentStatus === "Pending" ? entry.totalCost! : Math.max(0, entry.totalCost! - Number(paidAmount))))
    : "";
  const lastPaymentDate = payments.length > 0
    ? payments[payments.length - 1].paidDate
    : (entry.paymentStatus === "Paid" ? entry.receivedDate ?? "" : "");
  const paymentHistory = payments
    .map((p, index) => {
      const modePart = p.paymentMode
        ? ` (${p.paymentMode}${p.transactionId ? `, UTR: ${p.transactionId}` : ""})`
        : "";
      const notePart = p.notes ? ` - ${p.notes}` : "";
      return `#${index + 1} ${p.paidDate || ""}: ₹${p.amount}${modePart}${notePart}`;
    })
    .join(" | ");
  const transactionIds = Array.from(
    new Set([
      ...payments.map(p => p.transactionId).filter((v): v is string => Boolean(v)),
      ...(entry.transactionId ? [entry.transactionId] : []),
    ]),
  ).join(", ");
  const paymentAttachments = payments
    .filter(p => !p.isInitial && p.attachmentName)
    .map(p => p.attachmentName)
    .join(", ");

  return {
    "Procurement Date": entry.receivedDate ?? "",
    "Product / Item": entry.product || item?.product || "",
    "Quantity": entry.quantity ?? item?.quantity ?? "",
    "Unit": entry.unit || item?.unit || "",
    "Rate per Unit (₹)": entry.ratePerUnit ?? item?.ratePerUnit ?? "",
    "GST Option": entry.gstMode ?? "",
    "GST-less / Taxable Amount (₹)": entry.taxableAmount ?? "",
    "CGST 2.5% (₹)": entry.cgstAmount ?? "",
    "SGST 2.5% (₹)": entry.sgstAmount ?? "",
    "Total GST (₹)": entry.gstAmount ?? "",
    "Purchase Amount (₹)": entry.purchaseAmount ?? "",
    "Transportation (₹)": entry.transportationCost ?? "",
    "Total Procurement Cost (₹)": entry.totalCost ?? "",
    "Payment Status": entry.paymentStatus ?? "",
    "Latest Payment Mode": entry.paymentMode ?? "",
    "Paid Amount (₹)": paidAmount,
    "Balance Due (₹)": balanceDue,
    "Payment Count": payments.length || (entry.paymentStatus === "Paid" || Number(paidAmount) > 0 ? 1 : 0),
    "Last Payment Date": lastPaymentDate,
    "Payment History": paymentHistory,
    "Reference": entry.reference ?? "",
    "Transaction IDs": transactionIds,
    "Notes": entry.notes ?? "",
    "Invoice Attachment": entry.attachmentName ?? "",
    "Payment Attachments": paymentAttachments,
  };
}

export interface ExcelExportOptions {
  primaryHeaderRgb?: string;
  secondaryHeaderKeys?: Iterable<string>;
  secondaryHeaderRgb?: string;
}

export async function exportExcelRows(
  rows: Record<string, unknown>[],
  sheetName: string,
  filenamePrefix: string,
  options: ExcelExportOptions = {},
) {
  const [XLSX, { saveAs }] = await Promise.all([import("xlsx-js-style"), import("file-saver")]);
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const headers = Object.keys(rows[0] ?? {});
  const primaryRgb = options.primaryHeaderRgb ?? "1E3A8A";
  const secondaryRgb = options.secondaryHeaderRgb ?? "0F766E";
  const secondaryKeys = new Set(options.secondaryHeaderKeys ?? []);

  worksheet["!cols"] = headers.map(header => ({
    wch: Math.min(
      50,
      Math.max(header.length + 4, ...rows.map(row => String(row[header] ?? "").length + 3)),
    ),
  }));
  worksheet["!rows"] = [{ hpt: 28 }];

  const headerBorder = {
    top: { style: "thin" as const, color: { rgb: "CBD5E1" } },
    bottom: { style: "medium" as const, color: { rgb: "0F172A" } },
    left: { style: "thin" as const, color: { rgb: "475569" } },
    right: { style: "thin" as const, color: { rgb: "475569" } },
  };
  const bodyBorder = {
    top: { style: "thin" as const, color: { rgb: "E2E8F0" } },
    bottom: { style: "thin" as const, color: { rgb: "E2E8F0" } },
    left: { style: "thin" as const, color: { rgb: "E2E8F0" } },
    right: { style: "thin" as const, color: { rgb: "E2E8F0" } },
  };

  for (let col = 0; col < headers.length; col++) {
    const headerAddr = XLSX.utils.encode_cell({ r: 0, c: col });
    const headerCell = worksheet[headerAddr];
    if (headerCell) {
      const rgb = secondaryKeys.has(headers[col]) ? secondaryRgb : primaryRgb;
      headerCell.s = {
        fill: { patternType: "solid", fgColor: { rgb } },
        font: { bold: true, color: { rgb: "FFFFFF" }, sz: 11, name: "Calibri" },
        alignment: { horizontal: "center", vertical: "center", wrapText: true },
        border: headerBorder,
      };
    }

    for (let row = 1; row <= rows.length; row++) {
      const addr = XLSX.utils.encode_cell({ r: row, c: col });
      const cell = worksheet[addr];
      if (!cell) continue;
      cell.s = {
        ...(row % 2 === 0 ? { fill: { patternType: "solid", fgColor: { rgb: "F8FAFC" } } } : {}),
        font: { color: { rgb: "0F172A" }, sz: 10, name: "Calibri" },
        alignment: { vertical: "center", wrapText: true },
        border: bodyBorder,
      };
    }
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array", cellStyles: true });
  const blob = new Blob([buffer], { type: "application/octet-stream" });
  saveAs(blob, `${filenamePrefix}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
