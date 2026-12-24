import type {
  AssistedCustomerProfile,
  AssistedPricingSnapshot,
  AssistedSpecialDiscount,
  CustomerAddress,
  Order,
} from "../types/order";
import { extractGSTFromInclusivePrice } from "./gstCalculations";

const TERMINAL_LINK_STATES = new Set(["cancelled", "canceled", "expired", "closed"]);

export function isAssistedOrder(order?: Partial<Order> | null): boolean {
  return order?.orderSource === "admin_assisted";
}

export function formatInr(amount: number | undefined | null): string {
  const num = Number(amount ?? 0);
  return `₹${(Number.isFinite(num) ? num : 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function parseOrderTimestamp(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === "number") {
    const d = new Date(value > 1e12 ? value : value * 1000);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  if (typeof value === "object") {
    const obj = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof obj.toDate === "function") {
      const d = obj.toDate();
      return d instanceof Date && Number.isFinite(d.getTime()) ? d : null;
    }
    const sec = obj.seconds ?? obj._seconds;
    if (typeof sec === "number") {
      const d = new Date(sec * 1000);
      return Number.isFinite(d.getTime()) ? d : null;
    }
  }
  return null;
}

const istDateFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
});
const istTimeFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

export function formatIstDate(value: unknown): string {
  const d = parseOrderTimestamp(value);
  if (!d) return "—";
  return istDateFormatter.format(d);
}

export function formatIstDateTime(value: unknown): string {
  const d = parseOrderTimestamp(value);
  if (!d) return "—";
  return `${istDateFormatter.format(d)}, ${istTimeFormatter.format(d).toUpperCase()} IST`;
}

export type AssistedPaymentBadgeKey =
  | "paid"
  | "expired"
  | "link_failed"
  | "reconciliation"
  | "cancelled"
  | "pending";

export function deriveAssistedPaymentBadge(order?: Partial<Order> | null): {
  key: AssistedPaymentBadgeKey;
  label: string;
  badgeClass: string;
} {
  if (order?.paymentReconciliation?.required) {
    return {
      key: "reconciliation",
      label: "Reconciliation Required",
      badgeClass: "bg-rose-50 text-rose-800 ring-rose-300",
    };
  }
  const payLower = String(order?.payment_status || "").toLowerCase();
  if (payLower === "paid" || Boolean(order?.razorpay_payment_id || order?.payment_id)) {
    return {
      key: "paid",
      label: "Paid",
      badgeClass: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    };
  }
  const linkState = String(order?.paymentLink?.state || "").toLowerCase();
  const genStatus = String(order?.paymentLink?.generationStatus || "").toLowerCase();
  const orderStatus = String(order?.status || "").toLowerCase();
  if (linkState === "expired") {
    return {
      key: "expired",
      label: "Expired",
      badgeClass: "bg-orange-50 text-orange-800 ring-orange-200",
    };
  }
  if (orderStatus === "cancelled") {
    return {
      key: "cancelled",
      label: "Cancelled",
      badgeClass: "bg-red-50 text-red-700 ring-red-200",
    };
  }
  if (
    !order?.paymentLink?.providerLinkId &&
    ["failed", "ambiguous", "pending_persistence"].includes(genStatus)
  ) {
    return {
      key: "link_failed",
      label: "Link Failed",
      badgeClass: "bg-rose-50 text-rose-700 ring-rose-200",
    };
  }
  return {
    key: "pending",
    label: "Pending",
    badgeClass: "bg-amber-50 text-amber-800 ring-amber-200",
  };
}

export type AssistedLifecycleState =
  | "paid"
  | "review"
  | "cancelled"
  | "expired"
  | "link_failed"
  | "awaiting";

export function deriveAssistedLifecycleState(order?: Partial<Order> | null): AssistedLifecycleState {
  const status = String(order?.status || "").toLowerCase();
  if (status === "cancelled") return "cancelled";
  if (status === "payment review" || order?.stockDeductionStatus === "review") return "review";
  if (
    order?.stockDeductionStatus === "deducted" &&
    String(order?.payment_status || "").toLowerCase() === "paid"
  ) {
    return "paid";
  }
  const payBadge = deriveAssistedPaymentBadge(order);
  if (payBadge.key === "expired") return "expired";
  if (payBadge.key === "link_failed") return "link_failed";
  return "awaiting";
}

export function isAssistedFulfillableOrder(order?: Partial<Order> | null): boolean {
  if (!isAssistedOrder(order)) return true;
  const status = String(order?.status || "").toLowerCase();
  return (
    order?.stockDeductionStatus === "deducted" &&
    String(order?.payment_status || "").toLowerCase() === "paid" &&
    !["awaiting payment", "payment review", "cancelled", "returned"].includes(status)
  );
}

/**
 * Paid and stock-deducted Admin-Assisted Orders join the normal Online Orders
 * fulfillment queue without creating duplicate order documents, while unpaid,
 * expired, cancelled-before-payment, and Payment Review assisted orders remain
 * excluded from Online Orders fulfillment.
 */
export function isAssistedOnlineWorkflowOrder(order?: Partial<Order> | null): boolean {
  if (!isAssistedOrder(order)) return false;
  const status = String(order?.status || "").trim().toLowerCase().replace(/_/g, " ");
  if (["awaiting payment", "payment review"].includes(status)) return false;
  return (
    order?.stockDeductionStatus === "deducted" &&
    String(order?.payment_status || "").trim().toLowerCase() === "paid"
  );
}

export function isDistributorOrder(order?: Partial<Order> | null): boolean {
  return order?.orderSource !== "admin_assisted" &&
    (order?.orderChannel === "offline" || Boolean(order?.distributorId));
}
export function canDownloadInvoice(status?: string, order?: Partial<Order> | null): boolean {
  if (
    order?.orderSource === "admin_assisted" &&
    (order?.stockDeductionStatus !== "deducted" ||
      String(order?.payment_status || "").trim().toLowerCase() !== "paid")
  ) {
    return false;
  }
  if (isDistributorOrder(order)) {
    return Boolean(order?.invoiceStoragePath || order?.invoiceUrl) ||
      ["placed", "processing", "shipped", "out for delivery", "delivered"].includes(status?.toLowerCase() || "");
  }
  return ["processing", "shipped", "out for delivery", "delivered"].includes(status?.toLowerCase() || "");
}

export function hasActivePaymentLink(order?: Partial<Order> | null): boolean {
  const linkId = order?.paymentLink?.providerLinkId;
  const state = String(order?.paymentLink?.state || "").toLowerCase();
  return Boolean(linkId && !TERMINAL_LINK_STATES.has(state));
}

export function buildWhatsAppPaymentUrl(params: {
  phone?: string | null;
  orderNumber?: string | null;
  shortUrl?: string | null;
  amount?: number | null;
}): string | null {
  if (!params.shortUrl) return null;
  const digits = String(params.phone || "").replace(/\D/g, "");
  const recipient = digits.length === 10 ? `91${digits}` : digits;
  const text = [
    `Hello! Here is your UniVillage payment link for Order #${params.orderNumber || "Assisted Order"}`,
    params.amount ? `Total Payable: ${formatInr(params.amount)}` : "",
    `Pay securely via Razorpay: ${params.shortUrl}`,
  ]
    .filter(Boolean)
    .join("\n");
  const base = recipient ? `https://wa.me/${recipient}` : "https://wa.me/";
  return `${base}?text=${encodeURIComponent(text)}`;
}

export interface RawCustomerListRecord {
  id: string;
  name?: string;
  phone?: string;
  email?: string;
  disabled?: boolean;
  status?: string;
  adminArchivedUnder?: string;
  profileStatus?: string;
  isMember?: boolean;
  isKpMember?: boolean;
  membershipType?: string | null;
  membershipEndISO?: string | null;
  discountPercentage?: number;
  uvm?: string | null;
}

export function buildInitialCustomerProfile(
  raw: RawCustomerListRecord,
  nowMs: number = Date.now(),
): AssistedCustomerProfile {
  const endMs = raw.membershipEndISO ? new Date(raw.membershipEndISO).getTime() : NaN;
  const active =
    (raw.isMember ?? raw.isKpMember) === true && Number.isFinite(endMs) && endMs > nowMs;
  const hasPhone = Boolean(raw.phone && String(raw.phone).trim());
  const hasName = Boolean(raw.name && String(raw.name).trim());
  const profileStatus =
    raw.profileStatus === "complete" || raw.profileStatus === "incomplete" || raw.profileStatus === "missing"
      ? raw.profileStatus
      : hasName && hasPhone
        ? "complete"
        : "incomplete";

  return {
    id: raw.id,
    uid: raw.id,
    name: raw.name?.trim() || "Customer",
    phone: raw.phone || null,
    email: raw.email || null,
    profileStatus,
    disabled: Boolean(raw.disabled || raw.status === "disabled" || raw.adminArchivedUnder),
    membership: {
      id: raw.id,
      isMember: Boolean(raw.isMember ?? raw.isKpMember),
      active,
      membershipType: raw.membershipType || null,
      membershipEnd: raw.membershipEndISO || null,
      discountPercentage: active && typeof raw.discountPercentage === "number" ? raw.discountPercentage : 0,
      uvm: raw.uvm || null,
    },
  };
}

export function pickDefaultSavedAddress(addresses: CustomerAddress[]): CustomerAddress | null {
  if (!Array.isArray(addresses) || addresses.length === 0) return null;
  return addresses.find((a) => a.isDefault) || addresses[0];
}

export function formatSavedAddressOptionLabel(addr: CustomerAddress): string {
  const prefix = addr.isDefault ? `Home (Default)` : addr.name || "Address";
  const parts = [
    addr.appartment || addr.apartment,
    addr.address || addr.street,
    addr.landmark,
    addr.city,
    addr.pincode || addr.postal_code,
  ]
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter(Boolean);
  return `${prefix} — ${parts.join(", ")}`;
}

export function calculateDraftSpecialDiscountAmount(
  type: "percentage" | "fixed",
  rawValue: string | number,
  preSpecialSubtotal: number,
): number {
  const num = typeof rawValue === "number" ? rawValue : Number(String(rawValue || "").trim());
  if (!Number.isFinite(num) || num <= 0 || !Number.isFinite(preSpecialSubtotal) || preSpecialSubtotal <= 0) {
    return 0;
  }
  const computed = type === "percentage" ? (preSpecialSubtotal * Math.min(num, 100)) / 100 : Math.min(num, preSpecialSubtotal);
  return Math.round((computed + Number.EPSILON) * 100) / 100;
}

export function resolveAssistedVariantUnitPrice(
  variant: { price: number; originalPrice?: number | null; memberPrice?: number | null },
  isMember: boolean,
  discountPercentage = 0,
): number {
  if (!isMember) return variant.price;
  if (typeof variant.memberPrice === "number" && Number.isFinite(variant.memberPrice) && variant.memberPrice > 0) {
    return variant.memberPrice;
  }
  const base =
    typeof variant.originalPrice === "number" && Number.isFinite(variant.originalPrice) && variant.originalPrice > 0
      ? variant.originalPrice
      : variant.price;
  if (discountPercentage > 0) {
    return Math.round((base - (base * discountPercentage) / 100 + Number.EPSILON) * 100) / 100;
  }
  return variant.price;
}

export function resolveAssistedComboUnitPrice(
  combo: { comboPrice: number; kpMemberPrice?: number | null },
  isMember: boolean,
  discountPercentage = 0,
): number {
  if (!isMember) return combo.comboPrice;
  if (typeof combo.kpMemberPrice === "number" && Number.isFinite(combo.kpMemberPrice) && combo.kpMemberPrice > 0) {
    return combo.kpMemberPrice;
  }
  if (discountPercentage > 0) {
    return Math.round((combo.comboPrice - (combo.comboPrice * discountPercentage) / 100 + Number.EPSILON) * 100) / 100;
  }
  return combo.comboPrice;
}

export interface AssistedPricingPreviewLine {
  itemType: "product" | "combo";
  catalogUnitPrice: number;
  originalPrice?: number | null;
  memberPrice?: number | null;
  gstPercentage?: number | null;
  quantity: number;
}

/** Match Storefront intra-state GST rule: West Bengal (or unspecified default hub state) uses CGST + SGST. */
export function isIntraStateSupplyState(stateName?: string | null): boolean {
  const upper = String(stateName || "").trim().toUpperCase();
  if (!upper) return true;
  return upper === "WEST BENGAL" || upper === "WB";
}

function roundCurrency(value: number): number {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Compute an immediate client-side pricing & GST preview matching Storefront
 * `orderPricing` + `orderLineSnapshot` rules when items are selected before
 * customer/address verification completes.
 */
export function buildAssistedPricingPreview(
  lines: AssistedPricingPreviewLine[],
  options: {
    membershipActive?: boolean;
    kpDiscountPercentage?: number;
    addressState?: string | null;
    specialDiscount?: AssistedSpecialDiscount | null;
  } = {},
): AssistedPricingSnapshot | null {
  if (!Array.isArray(lines) || lines.length === 0) return null;

  const kpDiscountPercentage =
    options.membershipActive && typeof options.kpDiscountPercentage === "number" && options.kpDiscountPercentage > 0
      ? options.kpDiscountPercentage
      : 0;
  const isMember = kpDiscountPercentage > 0;

  let rawSubtotal = 0;
  let rawOriginalSubtotal = 0;
  let rawCatalogSubtotal = 0;

  const preparedLines = lines.map((line) => {
    const qty = Math.max(1, Math.floor(Number(line.quantity) || 1));
    const basePrice = Number.isFinite(Number(line.catalogUnitPrice)) ? Number(line.catalogUnitPrice) : 0;
    const origUnit =
      typeof line.originalPrice === "number" && Number.isFinite(line.originalPrice) && line.originalPrice > 0
        ? line.originalPrice
        : basePrice;

    const effectiveUnit =
      line.itemType === "combo"
        ? resolveAssistedComboUnitPrice(
            { comboPrice: basePrice, kpMemberPrice: line.memberPrice },
            isMember,
            kpDiscountPercentage
          )
        : resolveAssistedVariantUnitPrice(
            { price: basePrice, originalPrice: origUnit, memberPrice: line.memberPrice },
            isMember,
            kpDiscountPercentage
          );

    const gstPercentage =
      typeof line.gstPercentage === "number" && Number.isFinite(line.gstPercentage) && line.gstPercentage >= 0
        ? line.gstPercentage
        : 0;

    rawSubtotal += effectiveUnit * qty;
    rawOriginalSubtotal += origUnit * qty;
    rawCatalogSubtotal += basePrice * qty;

    return {
      gstPercentage,
      baseLineValue: roundCurrency(effectiveUnit * qty),
    };
  });

  const preSpecialSubtotal = Math.round(rawSubtotal);
  const originalSubtotal = Math.round(rawOriginalSubtotal);
  const catalogSubtotal = roundCurrency(rawCatalogSubtotal);
  const shipping = 0;
  const kpDiscountAmount = Math.max(originalSubtotal - preSpecialSubtotal, 0);
  const membershipDiscountAmount = isMember ? kpDiscountAmount : 0;

  let specialDiscountApplied = false;
  let specialDiscountType: "percentage" | "fixed" | "none" = "none";
  let specialDiscountValue = 0;
  let specialDiscountAmount = 0;
  let specialDiscountReason = "";

  const rawSpecial = options.specialDiscount;
  if (rawSpecial && typeof rawSpecial.value === "number" && Number.isFinite(rawSpecial.value) && rawSpecial.value > 0) {
    const candidateAmount =
      rawSpecial.type === "percentage" && rawSpecial.value < 100
        ? roundCurrency((preSpecialSubtotal * rawSpecial.value) / 100)
        : rawSpecial.type === "fixed" && rawSpecial.value < preSpecialSubtotal
          ? roundCurrency(rawSpecial.value)
          : 0;
    if (candidateAmount > 0 && preSpecialSubtotal - candidateAmount > 0) {
      specialDiscountApplied = true;
      specialDiscountType = rawSpecial.type;
      specialDiscountValue = rawSpecial.value;
      specialDiscountAmount = candidateAmount;
      specialDiscountReason = typeof rawSpecial.reason === "string" ? rawSpecial.reason.trim() : "";
    }
  }

  const subtotal = specialDiscountApplied ? roundCurrency(preSpecialSubtotal - specialDiscountAmount) : preSpecialSubtotal;
  const total = specialDiscountApplied ? roundCurrency(subtotal + shipping) : Math.round(preSpecialSubtotal + shipping);
  const totalPaise = specialDiscountApplied ? Math.round(total * 100) : Math.round(total) * 100;

  const baseSum = roundCurrency(preparedLines.reduce((sum, l) => sum + l.baseLineValue, 0));
  const lastPositiveIdx = preparedLines.reduce((last, l, idx) => (l.baseLineValue > 0 ? idx : last), -1);

  let totalTaxableAmount = 0;
  let totalTaxAmount = 0;

  if (specialDiscountApplied && baseSum > 0 && lastPositiveIdx >= 0) {
    const ratio = subtotal / baseSum;
    let allocated = 0;
    for (let i = 0; i < preparedLines.length; i += 1) {
      const line = preparedLines[i];
      const scaledLine =
        i === lastPositiveIdx ? roundCurrency(Math.max(0, subtotal - allocated)) : roundCurrency(line.baseLineValue * ratio);
      allocated = roundCurrency(allocated + scaledLine);
      const gst = extractGSTFromInclusivePrice(scaledLine, line.gstPercentage);
      totalTaxableAmount = roundCurrency(totalTaxableAmount + gst.taxableValue);
      totalTaxAmount = roundCurrency(totalTaxAmount + gst.gstAmount);
    }
  } else {
    for (const line of preparedLines) {
      const gst = extractGSTFromInclusivePrice(line.baseLineValue, line.gstPercentage);
      totalTaxableAmount = roundCurrency(totalTaxableAmount + gst.taxableValue);
      totalTaxAmount = roundCurrency(totalTaxAmount + gst.gstAmount);
    }
  }

  const intraState = isIntraStateSupplyState(options.addressState);
  const cgstAmount = intraState ? roundCurrency(totalTaxAmount / 2) : 0;
  const sgstAmount = intraState ? roundCurrency(totalTaxAmount - cgstAmount) : 0;
  const igstAmount = intraState ? 0 : totalTaxAmount;

  return {
    version: 1,
    currency: "INR",
    kpDiscountPercentage,
    catalogSubtotal,
    preSpecialSubtotal,
    subtotal,
    originalSubtotal,
    kpDiscountAmount,
    membershipDiscountAmount,
    specialDiscountApplied,
    specialDiscountType,
    specialDiscountValue,
    specialDiscountAmount,
    specialDiscountReason,
    totalDiscountAmount: roundCurrency(membershipDiscountAmount + specialDiscountAmount),
    shipping,
    gstIncluded: true,
    totalTaxableAmount,
    totalTaxAmount,
    taxRegime: intraState ? "intra_state" : "inter_state",
    cgstAmount,
    sgstAmount,
    igstAmount,
    total,
    totalPaise,
  };
}
