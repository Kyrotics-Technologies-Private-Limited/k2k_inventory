import type { Order, Shipment, TrackingInfo } from "../types/order";
import { CARRIER_MILESTONES, milestoneDate } from "./orderProgress";

type RecordWithShipment = Shipment & { id?: string; status: string; updated_at?: string };
const zone = "Asia/Kolkata";
const day = new Intl.DateTimeFormat("en-IN", { timeZone: zone, day: "numeric", month: "short", year: "numeric" });
const time = new Intl.DateTimeFormat("en-IN", { timeZone: zone, hour: "numeric", minute: "2-digit" });

function parseDate(value: unknown): Date | null {
  if (value && typeof value === "object") {
    const stamp = value as { seconds?: number; _seconds?: number };
    const seconds = stamp.seconds ?? stamp._seconds;
    if (typeof seconds !== "number") return null;
    const date = new Date(seconds * 1000);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return null;
  const key = value.slice(0, 10);
  const midnight = new Date(key + "T00:00:00Z");
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== key) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function scanTime(value: unknown) {
  if (typeof value === "string" && value.length === 10) return null;
  const date = parseDate(value);
  return date ? day.format(date) + " · " + time.format(date) + " IST" : null;
}

export const awbOf = (order: Shipment) => order.logistics?.awb_number || order.tracking_number || "";
const partnerOf = (order: Shipment) => order.logistics?.carrier || order.carrier ||
  (order.shipmentBooking?.state === "booked" ? "Shadowfax" : "");

export const SHADOWFAX_TRACKING_PORTAL = "https://www.shadowfax.in/track";

export function trackingUrl(order: RecordWithShipment, mode = import.meta.env.MODE) {
  const awb = awbOf(order);
  const partner = partnerOf(order).toLowerCase();
  const code = order.logistics?.status?.toLowerCase();
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(awb) || order.status?.toLowerCase() === "cancelled" ||
      code === "cancelled" || code === "cancelled_by_customer" ||
      (partner && partner !== "shadowfax")) return null;
  // Only use a carrier-provided, order-specific tracker route. The legacy
  // /track/{awb} path was guessed and is not a reliable tracking deep link.
  for (const raw of [order.logistics?.customer_track_url, order.customer_track_url]) {
    if (!raw) continue;
    try {
      const url = new URL(raw);
      const match = /^#\/track\/([A-Za-z0-9_-]+)(?:\/[A-Za-z0-9_-]+)*\/?$/.exec(url.hash);
      if (url.origin === "https://tracker.shadowfax.in" && !url.username && !url.password &&
          url.pathname === "/" && !url.search && match?.[1] === awb) {
        // Never send test AWBs to the live shipment-specific tracker.
        return mode === "production" ? url.href : SHADOWFAX_TRACKING_PORTAL;
      }
    } catch {
      // Invalid carrier metadata must never become a navigation target.
    }
  }
  return partner === "shadowfax" ? SHADOWFAX_TRACKING_PORTAL : null;
}

const labels: Record<string, string> = {
  new: "Shipment booked", assigned_for_pickup: "Pickup assigned", assigned_for_seller_pickup: "Pickup assigned",
  picked: "Picked up", recd_at_fwd_hub: "Received at hub", assigned_for_delivery: "Delivery agent assigned",
  ofd: "Out for delivery", nc: "Not contactable", na: "Delivery not attempted", cid: "Delivery rescheduled",
  on_hold: "Delivery on hold", reopen_ndr: "Delivery retry requested", rto: "Returning to origin",
  rts: "Returning to seller", rto_d: "Returned to origin", rts_d: "Returned to seller", lost: "Lost",
};

const bookingLabels = { pending: "Booking pending", rejected: "Booking rejected", review: "Check Shadowfax 360", booked: "Booked" };

// Carrier failure does not invalidate a newer saved, authenticated webhook scan.
function displayedScanTime(order: Order, previous?: TrackingInfo): number | undefined {
  const verified = milestoneDate(previous?.last_tracking_event?.timestamp || order.last_tracking_event?.timestamp, true);
  if (verified) return verified.getTime();
  const saved = milestoneDate(order.logistics?.last_updated, true);
  const receipt = milestoneDate(order.updated_at || order.updatedAt, true);
  // Historical receipts were sometimes copied into both fields. They are not
  // reliable evidence that a carrier scan is older than the displayed scan.
  return saved && saved.getTime() !== receipt?.getTime() ? saved.getTime() : undefined;
}

export function hasNewerSavedScan(order: Order, previous: TrackingInfo | undefined, data: TrackingInfo): boolean {
  if (data.order_id !== order.id || data.tracking_number !== awbOf(order)) return false;
  const incoming = milestoneDate(data.last_tracking_event?.timestamp, true)?.getTime();
  const displayed = displayedScanTime(order, previous);
  return incoming !== undefined && (displayed === undefined || incoming > displayed);
}

export function acceptsTrackingScan(order: Order, previous: TrackingInfo | undefined, data: TrackingInfo): boolean {
  if (data.order_id !== order.id || data.tracking_number !== awbOf(order)) return false;
  if (data.refresh === "failed") return hasNewerSavedScan(order, previous, data);
  const incoming = milestoneDate(data.last_tracking_event?.timestamp, true)?.getTime();
  const displayed = displayedScanTime(order, previous);
  return displayed === undefined || (incoming !== undefined && incoming >= displayed);
}

// Consume Storefront's persisted dates, even if a late pickup event fills a
// milestone without changing the latest scan. Never persist to Firestore here.
export function applyTracking(order: Order, data: TrackingInfo): Order {
  if (data.order_id !== order.id || data.tracking_number !== awbOf(order)) return order;
  const acceptScan = acceptsTrackingScan(order, undefined, data);
  const stage = (data.order_status?.toLowerCase() || order.status) as Order["status"];
  const scan = data.last_tracking_event;
  const code = scan?.status_code;
  const patch: Partial<Order> = {};
  const sources = { ...order.logistics?.milestone_sources };
  const logistics = { ...order.logistics };
  if (acceptScan) {
    patch.status = stage;
    patch.carrier = data.carrier ?? order.carrier;
    patch.last_tracking_event = scan ?? order.last_tracking_event;
    Object.assign(logistics, data.logistics ?? {});
    if (data.status_code) logistics.status = data.status_code;
    if (data.status) logistics.status_display = data.status;
    if (scan?.location) logistics.last_location = scan.location;
    if (scan?.description) logistics.last_comment = scan.description;
    if (milestoneDate(scan?.timestamp, true)) logistics.last_updated = scan!.timestamp;
    if (data.estimated_delivery_date !== undefined) {
      patch.estimated_delivery_date = data.estimated_delivery_date;
      // The existing normalized tracking response already validates the EDD.
      if (data.estimated_delivery_date) patch.estimated_delivery_source = "shadowfax_tracking";
    }
    if (scan && milestoneDate(scan.timestamp, true)) {
      if (stage === "cancelled" && (code === "cancelled" || code === "cancelled_by_customer")) patch.cancelledDate = scan.timestamp;
      if (stage === "returned" && (code === "rto_d" || code === "rts_d" || code === "returned_to_client")) patch.returnedDate = scan.timestamp;
    }
  }
  let changedMilestone = false;
  for (const key of CARRIER_MILESTONES) {
    const incoming = data.logistics?.milestone_sources?.[key] === "shadowfax"
      ? milestoneDate(data[key], true) : null;
    const existing = sources[key] === "shadowfax" ? milestoneDate(order[key], true) : null;
    if (incoming && (!existing || (acceptScan && incoming.getTime() !== existing.getTime()))) {
      patch[key] = incoming.toISOString();
      sources[key] = "shadowfax";
      changedMilestone = true;
    }
  }
  const picked = milestoneDate(data.picked_at, true) || milestoneDate(data.logistics?.picked_at, true);
  const existingPickup = milestoneDate(order.logistics?.picked_at, true);
  if (picked && (!existingPickup || acceptScan)) {
    logistics.picked_at = picked.toISOString();
    changedMilestone ||= !existingPickup || picked.getTime() !== existingPickup.getTime();
  } else if (existingPickup) {
    logistics.picked_at = order.logistics?.picked_at;
  }
  const processing = milestoneDate(data.processingDate);
  const existingProcessing = milestoneDate(order.processingDate);
  if (processing && (!existingProcessing || (acceptScan && processing.getTime() !== existingProcessing.getTime()))) {
    patch.processingDate = processing.toISOString();
    changedMilestone = true;
  }
  if (!milestoneDate(order.createdAt) && !milestoneDate(order.created_at)) {
    const created = milestoneDate(data.createdAt ?? data.created_at);
    if (created) {
      patch.createdAt = created.toISOString();
      changedMilestone = true;
    }
  }
  if (!acceptScan && !changedMilestone) return order;
  // Null/missing metadata in a response cannot erase verified milestone sources.
  logistics.milestone_sources = sources;
  return { ...order, ...patch, logistics };
}

export function shipmentView(order: RecordWithShipment, info?: TrackingInfo) {
  const logistics = info?.logistics ?? order.logistics;
  const awb = info?.tracking_number || awbOf(order);
  const state = order.shipmentBooking?.state;
  const booked = state === "booked" || !!awb;
  const booking = state ? bookingLabels[state] : awb ? "AWB assigned" : "Not booked";
  const code = info?.status_code || logistics?.status || "";
  const stage = (info?.order_status || order.status || "").toLowerCase();
  const terminal = ["delivered", "cancelled", "returned", "return requested", "lost"].includes(stage) ||
    ["lost", "delivered", "cancelled", "cancelled_by_customer", "rto_d", "rts_d", "returned_to_client"].includes(code);
  const returning = stage === "returning" || ["rto", "rts", "in_transit_return", "rts_in_process", "rto_nd", "rts_nd"].includes(code);
  const finalLabel = ["delivered", "cancelled", "returned", "return requested", "lost"].includes(stage)
    ? stage.charAt(0).toUpperCase() + stage.slice(1) : "";
  const exceptionLabel = ["lost", "cancelled", "cancelled_by_customer", "rto", "rts", "in_transit_return",
    "rts_in_process", "rto_nd", "rts_nd", "rto_d", "rts_d", "returned_to_client"].includes(code)
    ? labels[code] || info?.status || logistics?.status_display || code.replace(/_/g, " ") : "";
  const status = exceptionLabel || finalLabel || labels[code] || info?.status || logistics?.status_display || code.replace(/_/g, " ") ||
    (booked ? "No carrier scan yet" : "Unavailable");
  const picked = scanTime(info?.picked_at || logistics?.picked_at);
  const event = info?.last_tracking_event;
  // Earlier webhooks stored the same server receipt time on both fields.
  const oldReceipt = parseDate(logistics?.last_updated)?.getTime() === parseDate(order.updated_at)?.getTime();
  const last = info ? scanTime(event?.timestamp) : oldReceipt ? null : scanTime(logistics?.last_updated);
  const source = order.estimated_delivery_source;
  const stored = source && ["shadowfax_booking", "shadowfax_tracking", "shadowfax_webhook"].includes(source)
    ? order.estimated_delivery_date : !source && awb ? logistics?.estimated_delivery_date : null;
  // The normalized response has already been verified by the Storefront.
  const estimate = parseDate(info ? info.estimated_delivery_date : stored);
  const partner = info?.carrier || partnerOf(order);
  const expected = terminal || returning || !booked ? null : estimate ? day.format(estimate) :
    partner && partner.toLowerCase() !== "shadowfax" ? null : "Awaiting delivery estimate from Shadowfax.";
  return {
    awb, booking, partner, status, last, expected, terminal,
    pickup: picked || (info?.pickup_confirmed ? "Confirmed" : "Not confirmed"),
    location: event?.location || logistics?.last_location,
    remarks: event?.description || logistics?.last_comment,
    exception: stage === "lost" || code === "lost" || (!terminal && ["nc", "na", "cid", "on_hold", "reopen_ndr"].includes(code)),
    url: trackingUrl({ ...order, status: stage, logistics, tracking_number: awb, carrier: partner,
      customer_track_url: info?.customer_track_url || order.customer_track_url }),
  };
}
