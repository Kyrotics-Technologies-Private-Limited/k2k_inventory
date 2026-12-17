import type { Order, TrackingInfo } from "../types/order";
import { isShadowfaxManaged, orderProgress } from "./orderProgress";
import { awbOf } from "./shipment";

export interface ShippingLabel {
  orderId: string;
  awb: string;
  fileType: "pdf";
  labelUrl: string;
}

const validAwb = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/.test(value);
const prePickup = new Set(["", "new", "assigned_for_pickup", "assigned_for_seller_pickup"]);

export function labelEligibility(order: Order, tracking?: TrackingInfo): string | null {
  if (order.status.toLowerCase() !== "processing") return "Available after processing and before courier pickup.";
  const awb = awbOf(order);
  if (!validAwb(awb)) return "A valid Shadowfax AWB is required.";
  if (order.tracking_number && order.logistics?.awb_number && order.tracking_number !== order.logistics.awb_number) {
    return "Verify the shipment AWB before generating a label.";
  }
  if (order.shipmentBooking?.state !== "booked") return "A confirmed shipment booking is required.";
  const sameTracking = tracking?.order_id === order.id && tracking.tracking_number === awb ? tracking : undefined;
  if (!isShadowfaxManaged(order) || [order.carrier, order.logistics?.carrier, sameTracking?.carrier]
    .some(carrier => carrier && carrier.trim().toLowerCase() !== "shadowfax")) {
    return "Shipping labels are available for Shadowfax shipments only.";
  }
  const progress = orderProgress(order);
  if (progress.percent > 25 || progress.exception || order.logistics?.picked_at ||
      order.cancelledDate || order.returnedDate || sameTracking?.pickup_confirmed || sameTracking?.picked_at ||
      sameTracking?.logistics?.picked_at || (sameTracking?.order_status && sameTracking.order_status.toLowerCase() !== "processing") ||
      [order.logistics?.status, order.last_tracking_event?.status_code, sameTracking?.status_code,
        sameTracking?.logistics?.status, sameTracking?.last_tracking_event?.status_code]
        .some(code => !prePickup.has((code || "").toLowerCase()))) {
    return "New labels are available only before courier pickup.";
  }
  return null;
}

// Match the Inventory backend's exact HTTPS origin and object-path checks.
export function isTrustedLabelUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("https://") || value.length > 8192 ||
      /[\s\\]/.test(value) || Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
  try {
    const url = new URL(value);
    return url.origin === "https://storage.googleapis.com" && !url.username && !url.password && !url.hash &&
      url.pathname.split("/").filter(Boolean).length >= 2;
  } catch { return false; }
}

export class ShippingLabelError extends Error {
  constructor(readonly kind: "invalid" | "inaccessible" | "pdf" | "download") { super(kind); }
}

export function parseShippingLabel(data: unknown, orderId: string, awb: string): ShippingLabel {
  if (!data || typeof data !== "object") throw new ShippingLabelError("invalid");
  const value = data as Partial<ShippingLabel>;
  if (value.orderId !== orderId || !validAwb(value.awb) || value.awb !== awb ||
      value.fileType !== "pdf" || !isTrustedLabelUrl(value.labelUrl)) throw new ShippingLabelError("invalid");
  return { orderId, awb, fileType: "pdf", labelUrl: value.labelUrl };
}

export function labelGenerationError(error: unknown): string {
  if (error instanceof ShippingLabelError) return "Invalid label response. Verify the shipment and try again.";
  const failure = error as { code?: string; response?: { status?: number } } | null;
  if (failure?.code === "ECONNABORTED" || failure?.code === "ETIMEDOUT" || failure?.response?.status === 504) {
    return "Label generation timed out. Try again when ready.";
  }
  switch (failure?.response?.status) {
    case 400: return "Invalid order or label request.";
    case 401: return "Your session has expired. Sign in again.";
    case 403: return "Administrator access is required.";
    case 404: return "Order not found. Reopen the order and try again.";
    case 409: return "Shadowfax rejected this label request. Refresh tracking to verify shipment eligibility.";
    case 502: return "A verified shipping label could not be retrieved. Try again later.";
    case 503: return "Shipping label service is temporarily unavailable. Try again later.";
    default: return "Unable to generate the shipping label. Check your connection and try again.";
  }
}

// Only fetch the official PDF; do not send Firebase credentials to storage,
// follow redirects, or embed arbitrary HTML in the admin application.
export async function fetchShippingLabelPdf(label: ShippingLabel, signal?: AbortSignal): Promise<Blob> {
  if (!isTrustedLabelUrl(label.labelUrl)) throw new ShippingLabelError("invalid");
  const response = await fetch(label.labelUrl, {
    credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store", signal,
  });
  if ([400, 401, 403, 404, 410].includes(response.status)) throw new ShippingLabelError("inaccessible");
  if (!response.ok) throw new ShippingLabelError("download");
  const bytes = await response.blob();
  if (await bytes.slice(0, 5).text() !== "%PDF-") throw new ShippingLabelError("pdf");
  // No conversion, compression, or barcode redrawing: only the MIME type is set.
  return bytes.slice(0, bytes.size, "application/pdf");
}

export function shippingLabelFilename(awb: string): string {
  return `${awb}_label.pdf`;
}
