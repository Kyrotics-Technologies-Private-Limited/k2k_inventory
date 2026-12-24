import type { CarrierMilestone, Order, OrderStatus, Shipment } from "../types/order";
import { isDistributorOrder } from "./assistedOrder";

export const CARRIER_MILESTONES = ["shippedDate", "outForDeliveryDate", "deliveredDate"] as const;
const CARRIER_STAGES = ["shipped", "out for delivery", "delivered"];
const BOOKING_STATES = ["pending", "review", "rejected", "booked"];
export const SHADOWFAX_MANAGED_MESSAGE = "Shipment statuses are managed automatically by Shadowfax.";

// Keep the same ownership predicate as server/services/orderMilestones.js.
// An arbitrary tracking number alone is not evidence of carrier ownership.
export function isShadowfaxManaged(order: Shipment): boolean {
  const logistics = order.logistics;
  if ([order.carrier, logistics?.carrier].some(value => typeof value === "string" && value.trim().toLowerCase() === "shadowfax")) return true;
  if (BOOKING_STATES.includes(order.shipmentBooking?.state || "")) return true;
  if (CARRIER_MILESTONES.some(key => logistics?.milestone_sources?.[key] === "shadowfax")) return true;
  const awb = logistics?.awb_number || order.tracking_number;
  if (!awb || !/^[A-Za-z0-9_-]+$/.test(awb)) return false;
  return [logistics?.customer_track_url, order.customer_track_url].some(raw => {
    if (!raw) return false;
    try {
      const url = new URL(raw);
      const route = url.hash.match(/^#\/track\/([A-Za-z0-9_-]+)(?:\/|$)/);
      return url.origin === "https://tracker.shadowfax.in" && !url.username && !url.password &&
        (route?.[1] === awb || url.pathname.replace(/\/$/, "") === "/track/" + awb);
    } catch { return false; }
  });
}

// New unbooked online orders must not bypass the Processing/booking step.
// Preserve the existing legacy path for orders with independent courier metadata.
export function requiresShadowfaxForwardUpdates(order: Shipment): boolean {
  return isShadowfaxManaged(order) ||
    (!order.carrier?.trim() && !order.logistics?.carrier?.trim() &&
      !order.tracking_number && !order.logistics?.awb_number);
}

export function canManuallySetStatus(order: Shipment & Partial<Order>, status: OrderStatus): boolean {
  const orderStage = String(order.status || "").toLowerCase();
  if (isDistributorOrder(order)) {
    return !["cancelled", "returned", "lost"].includes(orderStage) &&
      (status === "cancelled" || status === "returned");
  }
  if (order.orderSource === "admin_assisted") {
    const deducted = order.stockDeductionStatus === "deducted" && String(order.payment_status || "").toLowerCase() === "paid";
    if (!deducted) {
      return status === "cancelled" && ["awaiting payment", "payment review"].includes(orderStage);
    }
  } else if (["awaiting payment", "payment review"].includes(orderStage)) {
    return status === "cancelled";
  }
  if (status === "processing" && orderStage && !["placed", "processing"].includes(orderStage)) return false;
  if (CARRIER_STAGES.includes(status) && requiresShadowfaxForwardUpdates(order)) return false;
  if (!isShadowfaxManaged(order)) return true;
  const carrierStatus = String(order.logistics?.status || '').toLowerCase();
  const booking = order.shipmentBooking?.state;
  if (status === 'processing') return true; // Storefront booking remains authoritative.
  if (CARRIER_STAGES.includes(status) || status === 'placed' || booking === 'pending' || booking === 'review') return false;
  if (status === 'returned') return ['rto_d', 'rts_d', 'returned_to_client'].includes(carrierStatus);
  if (status === 'cancelled') return (booking === 'rejected' && !order.logistics?.awb_number && !order.tracking_number) ||
    (['cancelled', 'cancelled_by_customer'].includes(carrierStatus) && !order.logistics?.picked_at);
  return false;
}

export function manualStatusOptions(order: Shipment & Partial<Order>, statuses: readonly OrderStatus[]): OrderStatus[] {
  return statuses.filter(status => canManuallySetStatus(order, status));
}

// Carrier timestamps require a real instant (not a date-only promise or an
// ambiguous local time). Firestore timestamp objects and ISO offsets are valid.
export function milestoneDate(value: unknown, carrier = false): Date | null {
  let date: Date | undefined;
  try {
    if (value instanceof Date) date = value;
    else if (value && typeof value === "object") {
      const stamp = value as { seconds?: number; _seconds?: number; toDate?: () => Date };
      if (typeof stamp.toDate === "function") date = stamp.toDate();
      else if (typeof (stamp.seconds ?? stamp._seconds) === "number") {
        date = new Date((stamp.seconds ?? stamp._seconds)! * 1000);
      }
    } else if (typeof value === "string" && value.trim()) {
      if (carrier && !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
      if (/^\d{4}-\d\d-\d\d/.test(value)) {
        const day = value.slice(0, 10);
        const midnight = new Date(day + "T00:00:00Z");
        if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return null;
      }
      date = new Date(value);
    } else if (!carrier && typeof value === "number") date = new Date(value);
  } catch { return null; }
  return date instanceof Date && Number.isFinite(date.getTime()) ? date : null;
}

export function verifiedCarrierDate(order: Order, key: CarrierMilestone): Date | null {
  const persisted = order.logistics?.milestone_sources?.[key] === "shadowfax"
    ? milestoneDate(order[key], true) : null;
  if (persisted) return persisted;
  // Legacy physical pickup evidence is independent of an order's last scan.
  if (key === "shippedDate") return milestoneDate(order.logistics?.picked_at, true);
  // A legacy, normalized delivery scan is usable only when it actually confirms
  // delivery. Never use last_updated, receipt time, or an unrelated scan.
  if (key === "deliveredDate" && order.status.toLowerCase() === "delivered" &&
      order.last_tracking_event?.status_code === "delivered") {
    return milestoneDate(order.last_tracking_event.timestamp, true);
  }
  return null;
}

const dateFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
function displayDate(date: Date) {
  return dateFormat.format(date) + ", " + timeFormat.format(date).toLowerCase() + " IST";
}

export const PROGRESS_LABELS = ["Order Placed", "Processing", "Shipped", "Out for Delivery", "Delivered"] as const;
export function orderProgress(order: Order) {
  const managed = isShadowfaxManaged(order);
  const stage = order.status.toLowerCase();
  const code = order.logistics?.status?.toLowerCase() || "";
  const exception = ["cancelled", "lost", "returning", "returned", "return requested"].includes(stage) ||
    (managed && ["lost", "cancelled", "cancelled_by_customer", "rto", "rts", "in_transit_return",
      "rts_in_process", "rto_nd", "rts_nd", "rto_d", "rts_d", "returned_to_client"].includes(code));
  const dates = [
    milestoneDate(order.createdAt) || milestoneDate(order.created_at) || milestoneDate(order.placedDate),
    milestoneDate(order.processingDate) || (!managed ? milestoneDate(order.processing_at) : null),
    managed ? verifiedCarrierDate(order, "shippedDate") : milestoneDate(order.shippedDate) || milestoneDate(order.shipped_at),
    managed ? verifiedCarrierDate(order, "outForDeliveryDate") : milestoneDate(order.outForDeliveryDate),
    managed ? verifiedCarrierDate(order, "deliveredDate") : milestoneDate(order.deliveredDate) || milestoneDate(order.delivered_at),
  ];
  const unpaidAssisted =
    ["awaiting payment", "payment review"].includes(stage) ||
    (order.orderSource === "admin_assisted" && order.stockDeductionStatus !== "deducted" && stage !== "cancelled");
  const statusIndex = ["placed", "processing", "shipped", "out for delivery", "delivered"].indexOf(stage);
  let reached = unpaidAssisted ? -1 : Math.max(0, statusIndex);
  // Legacy orders could be marked Shipped when only the AWB was booked.
  // Explicit pre-pickup evidence cannot represent a physical handover.
  if (!unpaidAssisted && managed && stage === "shipped" && !dates[2] &&
      ["new", "assigned_for_pickup", "assigned_for_seller_pickup"].includes(code)) reached = 1;
  if (!managed && ["returning", "return requested"].includes(stage)) reached = Math.max(reached, 2);
  for (let i = 1; i < dates.length; i++) {
    if (!unpaidAssisted && dates[i] && !(exception && i === 4)) reached = Math.max(reached, i);
  }
  if (exception) reached = Math.min(reached, 3);
  return {
    managed, exception, percent: Math.max(0, reached * 25),
    steps: PROGRESS_LABELS.map((label, index) => ({
      label,
      reached: index <= reached,
      timestamp: index > reached ? "Pending" : dates[index] ? displayDate(dates[index]!) : "Time unavailable",
    })),
  };
}
