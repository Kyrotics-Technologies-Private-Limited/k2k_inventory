import {
  businessTypes,
  downloadVendorAttachment,
  exportExcelRows,
  readVendorAttachment,
  vendorError,
} from "./vendorApi";
import type { OfflineOrderPayment } from "../../types/order";
import type { Vendor, VendorSummary } from "./vendorApi";

export {
  businessTypes,
  downloadVendorAttachment as downloadDistributorAttachment,
  exportExcelRows,
  readVendorAttachment as readDistributorAttachment,
  vendorError as distributorError,
};

export type DistributorRole = "Distributor" | "Retailer";

export interface DistributorSummary extends Omit<VendorSummary, "role"> {
  role?: DistributorRole | "";
  gstin?: string;
  state?: string;
}

export interface Distributor extends Omit<Vendor, "role"> {
  role?: DistributorRole | "";
}

export interface DistributorExportRow extends Distributor {
  orderCount: number;
  totalOrderValue: number;
}

export interface DistributorOrderSummary {
  id: string;
  orderNumber: string;
  status: string;
  total_amount: number;
  payment_method: string;
  payment_status: string;
  paidAmount?: number;
  balanceDue?: number;
  payments?: OfflineOrderPayment[];
  transaction_id?: string;
  created_at: string | null;
  items: Array<{
    name?: string;
    productName?: string;
    variant_name?: string;
    quantity?: number;
    unit_price?: number;
    price?: number;
  }>;
}

export const distributorApiPath = "/admin/distributors";
export const distributorPath = (id: string) =>
  `${distributorApiPath}/${encodeURIComponent(id)}`;

export function distributorExcelColumns(distributor?: Partial<Distributor> | null) {
  const category =
    distributor?.category === "Business"
      ? "Business"
      : distributor?.category
        ? "Individual/Unregistered"
        : "";
  const business = category === "Business";
  return {
    "Role": distributor?.role === "Retailer" ? "Retailer" : "Distributor",
    "Status": distributor ? (distributor.disabled ? "Disabled" : "Active") : "",
    "Category": category,
    "Distributor / Retailer Name": distributor?.name ?? "",
    "Business Type": business ? (distributor?.businessType ?? "") : "",
    "Registration No./ CIN": business ? (distributor?.registrationNumber ?? "") : "",
    "Proprietor Name": business ? (distributor?.proprietorName ?? "") : "",
    "Contact Person": business ? (distributor?.contactName ?? "") : "",
    "Phone Number": distributor?.phone ?? "",
    "Email": distributor?.email ?? "",
    "Full Address": distributor?.address ?? "",
    "Street / Landmark": distributor?.addressLine ?? "",
    "Village / Town": distributor?.village ?? "",
    "P.O. (Post Office)": distributor?.postOffice ?? "",
    "P.S. (Police Station)": distributor?.policeStation ?? "",
    "District": distributor?.district ?? "",
    "State": distributor?.state ?? "",
    "PIN Code": distributor?.pincode ?? "",
    "PAN": distributor?.pan ?? "",
    "Aadhaar Number": distributor?.aadharNumber ?? "",
    "GST Registered": distributor?.gstRegistered ?? "",
    "GSTIN": distributor?.gstin ?? "",
    "FSSAI Number": business ? (distributor?.fssaiNumber ?? "") : "",
    "FSSAI Validity Date": business ? (distributor?.fssaiExpiry ?? "") : "",
    "FSSAI Certificate": business ? (distributor?.certificateName ?? "") : "",
  };
}
