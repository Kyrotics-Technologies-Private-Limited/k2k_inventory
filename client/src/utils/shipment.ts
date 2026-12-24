import type { Order, Shipment, TrackingInfo } from "../types/order";
import { CARRIER_MILESTONES, isShadowfaxManaged, milestoneDate, verifiedCarrierDate } from "./orderProgress";

type RecordWithShipment = Shipment & {
  id?: string;
  status: string;
  updated_at?: string;
  deliveredDate?: Order["deliveredDate"];
  delivered_at?: string;
  last_tracking_event?: Order["last_tracking_event"];
};
const zone = "Asia/Kolkata";
const day = new Intl.DateTimeFormat("en-IN", { timeZone: zone, day: "numeric", month: "short", year: "numeric" });
const time = new Intl.DateTimeFormat("en-IN", { timeZone: zone, hour: "numeric", minute: "2-digit" });
const fullDeliveryDay = new Intl.DateTimeFormat("en-IN", {
  timeZone: zone,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

export const BOOKED_EDD_UNAVAILABLE = "Delivery date will be updated soon";
const VERIFIED_EDD_SOURCES = new Set(["shadowfax_booking", "shadowfax_tracking", "shadowfax_webhook", "shadowfax"]);
export const MANUAL_EDD_SOURCE = "admin_manual";
const EXCEPTION_CARRIER_CODES = new Set([
  "lost", "cancelled", "cancelled_by_customer", "rto", "rts",
  "in_transit_return", "rts_in_process", "rto_nd", "rts_nd", "rto_d", "rts_d", "returned_to_client",
]);

export function formatDeliveryDate(date: Date): string {
  const parts = fullDeliveryDay.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? "";
  const weekday = part("weekday");
  const dayNum = part("day");
  const month = part("month");
  const year = part("year");
  return weekday && dayNum && month && year
    ? `${weekday}, ${dayNum} ${month} ${year}`
    : fullDeliveryDay.format(date);
}

export function parseDeliveryDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (value && typeof value === "object") {
    const stamp = value as { seconds?: number; _seconds?: number; toDate?: () => Date };
    if (typeof stamp.toDate === "function") {
      try {
        const d = stamp.toDate();
        return d instanceof Date && Number.isFinite(d.getTime()) ? d : null;
      } catch {
        return null;
      }
    }
    const seconds = stamp.seconds ?? stamp._seconds;
    if (typeof seconds !== "number") return null;
    const date = new Date(seconds * 1000);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d\d-\d\d(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(trimmed)) return null;
  const key = trimmed.slice(0, 10);
  const midnight = new Date(key + "T00:00:00Z");
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== key) return null;
  const isoCandidate = trimmed.length === 10
    ? trimmed
    : trimmed.includes(" ") ? trimmed.replace(" ", "T") : trimmed;
  const needsZone = isoCandidate.length > 10 && !/(?:Z|[+-]\d\d:\d\d)$/.test(isoCandidate);
  const date = new Date(needsZone ? `${isoCandidate}+05:30` : isoCandidate);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function scanTime(value: unknown) {
  if (typeof value === "string" && value.trim().length === 10) return null;
  const date = parseDeliveryDate(value);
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

function getVerifiedCarrierEstimateRaw(order: Shipment): unknown {
  const source = order.estimated_delivery_source;
  const awb = awbOf(order);
  const booked = order.shipmentBooking?.state === "booked" || Boolean(awb);
  if (source) {
    if (source === MANUAL_EDD_SOURCE) return booked && awb ? order.estimated_delivery_date : null;
    if (VERIFIED_EDD_SOURCES.has(source)) {
      if (parseDeliveryDate(order.estimated_delivery_date)) return order.estimated_delivery_date;
      if (parseDeliveryDate(order.logistics?.estimated_delivery_date)) return order.logistics?.estimated_delivery_date;
    }
    return null;
  }
  if (booked && awb && parseDeliveryDate(order.logistics?.estimated_delivery_date)) {
    return order.logistics?.estimated_delivery_date;
  }
  return null;
}

export function canSetManualEstimate(order: Order): boolean {
  const carriers = [order.carrier, order.logistics?.carrier].filter(Boolean);
  const awb = awbOf(order);
  const state = order.shipmentBooking?.state;
  const source = order.estimated_delivery_source;
  return Boolean(/^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/.test(awb) && (!order.tracking_number || order.tracking_number === awb) &&
    isShadowfaxManaged(order) && carriers.length && carriers.every(value => value?.trim().toLowerCase() === "shadowfax") &&
    (!state || state === "booked") && !order.distributorId && order.orderChannel !== "offline" &&
    ["processing", "shipped", "out for delivery"].includes(order.status.toLowerCase()) &&
    !EXCEPTION_CARRIER_CODES.has(order.logistics?.status?.toLowerCase() || "") &&
    order.logistics?.status?.toLowerCase() !== "delivered" &&
    (source === MANUAL_EDD_SOURCE || !getVerifiedCarrierEstimateRaw(order)));
}

function incomingTrackingEstimateRaw(data?: TrackingInfo): unknown {
  if (!data) return null;
  if (parseDeliveryDate(data.estimated_delivery_date)) return data.estimated_delivery_date;
  if (parseDeliveryDate(data.logistics?.estimated_delivery_date)) return data.logistics?.estimated_delivery_date;
  return null;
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
    if (scan && milestoneDate(scan.timestamp, true)) {
      if (stage === "cancelled" && (code === "cancelled" || code === "cancelled_by_customer")) patch.cancelledDate = scan.timestamp;
      if (stage === "returned" && (code === "rto_d" || code === "rts_d" || code === "returned_to_client")) patch.returnedDate = scan.timestamp;
    }
  }
  const existingEddRaw = getVerifiedCarrierEstimateRaw(order);
  const existingEdd = parseDeliveryDate(existingEddRaw);
  const incomingEddRaw = incomingTrackingEstimateRaw(data);
  const incomingEdd = parseDeliveryDate(incomingEddRaw);
  let changedEdd = false;
  if (incomingEdd && (acceptScan || !existingEdd)) {
    patch.estimated_delivery_date = typeof incomingEddRaw === "string" ? incomingEddRaw : incomingEdd.toISOString();
    patch.estimated_delivery_source = data.estimated_delivery_source || "shadowfax_tracking";
    changedEdd = !existingEdd || incomingEdd.getTime() !== existingEdd.getTime() || patch.estimated_delivery_source !== order.estimated_delivery_source;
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
  if (!acceptScan && !changedMilestone && !changedEdd) return order;
  // Null/missing metadata in a response cannot erase verified milestone sources.
  logistics.milestone_sources = sources;
  return { ...order, ...patch, logistics };
}

export function mergeRefreshedOrder(prev: Order | null, incoming: Order): Order {
  if (!prev || prev.id !== incoming.id) return incoming;
  const prevAwb = awbOf(prev);
  const nextAwb = awbOf(incoming);
  if (prevAwb && nextAwb && prevAwb !== nextAwb) return incoming;

  const incomingTerminal = ["delivered", "cancelled", "returned", "return requested", "lost"].includes(incoming.status);
  const merged = { ...incoming };

  if (prevAwb && !nextAwb && !incomingTerminal && prev.status === "processing") {
    merged.tracking_number = prev.tracking_number;
    merged.carrier = incoming.carrier ?? prev.carrier;
    merged.shipmentBooking = incoming.shipmentBooking ?? prev.shipmentBooking;
    merged.logistics = { ...prev.logistics, ...incoming.logistics, awb_number: prevAwb };
  }

  if (!incomingTerminal && !parseDeliveryDate(getVerifiedCarrierEstimateRaw(merged))) {
    const prevVerified = getVerifiedCarrierEstimateRaw(prev);
    if (parseDeliveryDate(prevVerified)) {
      merged.estimated_delivery_date = typeof prevVerified === "string" ? prevVerified : parseDeliveryDate(prevVerified)!.toISOString();
      merged.estimated_delivery_source = prev.estimated_delivery_source ?? "shadowfax_tracking";
    }
  }

  return merged;
}

export function shipmentView(order: RecordWithShipment, info?: TrackingInfo) {
  const awb = awbOf(order);
  const matchedInfo = info && (!order.id || info.order_id === order.id) && (!awb || info.tracking_number === awb)
    ? info
    : undefined;
  const logistics = matchedInfo?.logistics ?? order.logistics;
  const activeAwb = matchedInfo?.tracking_number || awb;
  const state = order.shipmentBooking?.state;
  const booked = state === "booked" || !!activeAwb;
  const booking = state ? bookingLabels[state] : activeAwb ? "AWB assigned" : "Not booked";
  const code = (matchedInfo?.status_code || logistics?.status || "").toLowerCase();
  const stage = (matchedInfo?.order_status || order.status || "").toLowerCase();
  const terminal = ["delivered", "cancelled", "returned", "return requested", "lost"].includes(stage) ||
    ["lost", "delivered", "cancelled", "cancelled_by_customer", "rto_d", "rts_d", "returned_to_client"].includes(code);
  const returning = stage === "returning" || ["rto", "rts", "in_transit_return", "rts_in_process", "rto_nd", "rts_nd"].includes(code);
  const finalLabel = ["delivered", "cancelled", "returned", "return requested", "lost"].includes(stage)
    ? stage.charAt(0).toUpperCase() + stage.slice(1) : "";
  const exceptionLabel = EXCEPTION_CARRIER_CODES.has(code)
    ? labels[code] || matchedInfo?.status || logistics?.status_display || code.replace(/_/g, " ") : "";
  const status = exceptionLabel || finalLabel || labels[code] || matchedInfo?.status || logistics?.status_display || code.replace(/_/g, " ") ||
    (booked ? "No carrier scan yet" : "Unavailable");
  const picked = scanTime(matchedInfo?.picked_at || logistics?.picked_at);
  const event = matchedInfo?.last_tracking_event;
  // Earlier webhooks stored the same server receipt time on both fields.
  const oldReceipt = parseDeliveryDate(logistics?.last_updated)?.getTime() === parseDeliveryDate(order.updated_at)?.getTime();
  const last = matchedInfo ? scanTime(event?.timestamp) : oldReceipt ? null : scanTime(logistics?.last_updated);
  const partner = matchedInfo?.carrier || partnerOf(order);
  const isShadowfax = !partner || partner.toLowerCase() === "shadowfax";

  // Actual delivery date when delivered without a contradicting carrier exception
  let actualDelivery: string | null = null;
  if (stage === "delivered" && !EXCEPTION_CARRIER_CODES.has(code)) {
    const mergedForDelivery = matchedInfo
      ? {
          ...order,
          status: stage,
          carrier: partner,
          deliveredDate: matchedInfo.deliveredDate ?? order.deliveredDate,
          last_tracking_event: matchedInfo.last_tracking_event ?? order.last_tracking_event,
          logistics: { ...order.logistics, ...matchedInfo.logistics },
        } as Order
      : (order as Order);
    const managed = isShadowfaxManaged(mergedForDelivery);
    const deliveredDt = managed
      ? verifiedCarrierDate(mergedForDelivery, "deliveredDate")
      : milestoneDate(mergedForDelivery.deliveredDate) || milestoneDate(mergedForDelivery.delivered_at);
    if (deliveredDt) {
      actualDelivery = formatDeliveryDate(deliveredDt);
    }
  }

  let expected: string | null = null;
  let isPreliminary = false;
  if (!terminal && !returning) {
    if (!booked) {
      const prelimDt = parseDeliveryDate(order.estimated_delivery_date)
        || parseDeliveryDate(order.logistics?.estimated_delivery_date);
      if (prelimDt) {
        expected = formatDeliveryDate(prelimDt);
        isPreliminary = true;
      }
    } else {
      const infoEdd = parseDeliveryDate(incomingTrackingEstimateRaw(matchedInfo));
      const storedEdd = parseDeliveryDate(getVerifiedCarrierEstimateRaw(order));
      const verifiedEstimate = infoEdd || storedEdd;
      if (verifiedEstimate) {
        expected = formatDeliveryDate(verifiedEstimate);
      } else if (isShadowfax) {
        expected = BOOKED_EDD_UNAVAILABLE;
      }
    }
  }

  const expectedPending = expected === BOOKED_EDD_UNAVAILABLE;
  const expectedLabel = actualDelivery
    ? "Actual Delivery Date"
    : expected
      ? isPreliminary
        ? "Estimated Delivery Date (Preliminary)"
        : "Expected Delivery Date"
      : null;
  const deliveryValue = actualDelivery ?? expected;

  return {
    awb: activeAwb, booking, partner, status, last, expected, terminal,
    actualDelivery, expectedLabel, deliveryValue, isPreliminary, expectedPending,
    pickup: picked || (matchedInfo?.pickup_confirmed ? "Confirmed" : "Not confirmed"),
    location: event?.location || logistics?.last_location,
    remarks: event?.description || logistics?.last_comment,
    exception: stage === "lost" || code === "lost" || (!terminal && ["nc", "na", "cid", "on_hold", "reopen_ndr"].includes(code)),
    url: trackingUrl({ ...order, status: stage, logistics, tracking_number: activeAwb, carrier: partner,
      customer_track_url: matchedInfo?.customer_track_url || order.customer_track_url }),
  };
}
