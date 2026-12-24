import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { DeliveryTracking, ShipmentSummary } from "../../components/admin/DeliveryTracking";
import { OrderCancellationNotice } from "../../components/admin/OrderCancellationNotice";
import { orderApi, canDownloadInvoice } from "../../services/api/orderApi";
import type { Order, TrackingInfo } from "../../types/order";
import {
  applyTracking,
  canSetManualEstimate,
  BOOKED_EDD_UNAVAILABLE,
  formatDeliveryDate,
  mergeRefreshedOrder,
  parseDeliveryDate,
  scanTime,
  SHADOWFAX_TRACKING_PORTAL,
  shipmentView,
  trackingUrl,
} from "../shipment";
import { verifiedCarrierDate } from "../orderProgress";

const api = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), patch: vi.fn(), put: vi.fn() }));
vi.mock("../../services/api/api", () => ({ default: api }));
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

const base: Order = { id: "mock", userId: "owner", status: "placed", total_amount: 500 };
const booked: Order = { ...base, status: "processing", shipmentBooking: { state: "booked" },
  logistics: { awb_number: "MOCK42", status: "assigned_for_pickup" } };
const scan = "2027-02-28T19:15:00Z";
const normalized: TrackingInfo = {
  order_id: "mock", order_status: "Shipped", tracking_number: "MOCK42", carrier: "Shadowfax",
  status: "Not Contactable", status_code: "nc", pickup_confirmed: true, picked_at: scan,
  history: [], estimated_delivery_date: "2027-03-03", customer_track_url: null, refresh: "ok",
  logistics: null, last_tracking_event: { status: "Not Contactable", status_code: "nc",
    timestamp: scan, location: "Hub", description: "No answer" },
};

describe("Admin delivery and tracking", () => {
  it("displays a manual date and permits editing only for an active booked shipment", () => {
    const active: Order = { ...booked, carrier: "Shadowfax" };
    const manual: Order = { ...active, estimated_delivery_date: "2027-03-03", estimated_delivery_source: "admin_manual" };
    expect(canSetManualEstimate(active)).toBe(true);
    expect(canSetManualEstimate(booked)).toBe(false);
    expect(canSetManualEstimate({ ...active, tracking_number: "OTHER" })).toBe(false);
    expect(canSetManualEstimate(manual)).toBe(true);
    expect(shipmentView(manual).expected).toBe("Wednesday, 3 March 2027");
    expect(mergeRefreshedOrder(manual, { ...booked, estimated_delivery_date: null }).estimated_delivery_source).toBe("admin_manual");
    expect(canSetManualEstimate({ ...manual, estimated_delivery_source: "shadowfax_tracking" })).toBe(false);
    expect(canSetManualEstimate({ ...manual, status: "delivered" })).toBe(false);
    expect(canSetManualEstimate(base)).toBe(false);
  });
  it.each([
    ["Cancelled", "cancelled_by_customer", "cancelledDate"],
    ["Returned", "rto_d", "returnedDate"],
    ["Delivered", "delivered", "deliveredDate"],
  ] as const)("requires a matching carrier scan for the %s date", (stage, code, field) => {
    const data = { ...normalized, order_status: stage };
    const order = applyTracking(booked, data);
    expect(order[field]).toBeUndefined();
    expect(shipmentView(order).status).toBe(stage);
    expect(shipmentView(order, data).exception).toBe(false);
    const updated = applyTracking(booked, { ...data, last_tracking_event: {
      timestamp: scan, status: stage, status_code: code,
    } });
    if (field === "deliveredDate") {
      // Legacy exact delivery evidence is read-only; it must not masquerade as
      // a persisted, provenance-tagged deliveredDate.
      expect(updated.deliveredDate).toBeUndefined();
      expect(verifiedCarrierDate(updated, field)?.toISOString()).toBe(scan.replace("Z", ".000Z"));
    } else expect(updated[field]).toBe(scan);
  });

  it("ignores failed and mismatched updates", () => {
    const sameScan = { ...booked, logistics: { ...booked.logistics, last_updated: scan } };
    const failed = applyTracking(sameScan, { ...normalized, refresh: "failed" });
    expect(failed.status).toBe(sameScan.status);
    expect(verifiedCarrierDate(failed, "shippedDate")?.toISOString()).toBe(scan.replace("Z", ".000Z"));
    expect(applyTracking(booked, { ...normalized, refresh: "failed" }).status).toBe("shipped");
    expect(applyTracking(booked, { ...normalized, tracking_number: "OTHER" })).toBe(booked);
    expect(applyTracking(booked, { ...normalized, order_id: "OTHER" })).toBe(booked);
  });

  it("keeps the verified forward estimate at a pickup-side hub", () => {
    const data = { ...normalized, order_status: "Shipped", status: "Received at pickup-side hub", status_code: "recd_at_rev_hub" };
    expect(shipmentView(booked, data).expected).toBe("Wednesday, 3 March 2027");
  });

  it("fetches a PDF and cancels through the atomic status endpoint without discarded stock reads", async () => {
    api.get.mockResolvedValueOnce({ data: { type: "text/html" } });
    await expect(orderApi.downloadInvoiceFile("mock")).rejects.toThrow("Expected an invoice PDF");
    expect(api.get).toHaveBeenCalledWith("/orders/mock/invoice?download=true", { responseType: "blob" });
    api.patch.mockResolvedValueOnce({ data: {} });
    await orderApi.updateOrderStatus("mock", { status: "cancelled" });
    expect(api.patch).toHaveBeenCalledWith("/orders/mock/status", { status: "cancelled" });
    expect(api.get).toHaveBeenCalledTimes(1);
  });
  it.each(["pending", "review", "rejected", "booked"] as const)("handles %s without an AWB", state => {
    const order = { ...base, shipmentBooking: { state } };
    const html = renderToStaticMarkup(createElement(DeliveryTracking, { order }));
    expect(html).toContain(({ pending: "Booking pending", review: "Check Shadowfax 360",
      rejected: "Booking rejected", booked: "Booked" })[state]);
    expect(html).not.toContain("Refresh Tracking");
    expect(html).not.toContain("Track Order");
    expect(html.includes(BOOKED_EDD_UNAVAILABLE)).toBe(state === "booked");
  });

  it("does not infer pickup from a booking, assignment or shipped stage", () => {
    expect(shipmentView(booked)).toMatchObject({ awb: "MOCK42", partner: "Shadowfax",
      status: "Pickup assigned", pickup: "Not confirmed", expected: BOOKED_EDD_UNAVAILABLE });
    expect(shipmentView({ ...booked, status: "shipped" }).pickup).toBe("Not confirmed");
  });

  it("uses actual scans, revised estimates and exception remarks", () => {
    const view = shipmentView(booked, normalized);
    expect(view).toMatchObject({ status: "Not contactable", exception: true, location: "Hub", remarks: "No answer",
      expected: "Wednesday, 3 March 2027", expectedLabel: "Expected Delivery Date" });
    expect(view.pickup).toContain("1 Mar 2027");
    expect(view.last).toContain("IST");
    expect(scanTime({ _seconds: Date.parse(scan) / 1000 })).toBe(view.last);
    expect(scanTime("2027-01-05")).toBeNull();
    expect(shipmentView(booked, { ...normalized, estimated_delivery_date: "2027-03-02" }).expected).toBe("Tuesday, 2 March 2027");
  });

  it.each(["2027-02-29", "5 days", null])("rejects invalid or absent estimates (%s)", date => {
    expect(shipmentView({ ...booked, estimated_delivery_date: date, estimated_delivery_source: "shadowfax_booking" }).expected)
      .toBe(BOOKED_EDD_UNAVAILABLE);
  });

  it("suppresses artificial legacy dates and server receipt times", () => {
    const legacy = { ...booked, updated_at: scan, estimated_delivery_date: "2027-03-01",
      logistics: { ...booked.logistics, last_updated: scan, estimated_delivery_date: "2027-03-04" } };
    expect(shipmentView({ ...legacy, estimated_delivery_source: "configured_fallback" }).expected).toBe(BOOKED_EDD_UNAVAILABLE);
    expect(shipmentView({ ...legacy, estimated_delivery_source: "shadowfax_serviceability" }).expected).toBe(BOOKED_EDD_UNAVAILABLE);
    expect(shipmentView(legacy).last).toBeNull();
    expect(shipmentView(legacy).expected).toBe("Thursday, 4 March 2027");
    expect(shipmentView({ ...legacy, estimated_delivery_source: "shadowfax_booking" }).expected).toBe("Monday, 1 March 2027");
    expect(renderToStaticMarkup(createElement(ShipmentSummary, { order: base }))).toBe("");
  });

  it.each(["delivered", "cancelled", "returned", "return requested", "lost"] as const)("stops forward estimates for %s", status => {
    const html = renderToStaticMarkup(createElement(DeliveryTracking, { order: { ...booked, status } }));
    expect(html).not.toContain("Refresh Tracking");
    expect(html).not.toContain(BOOKED_EDD_UNAVAILABLE);
    expect(html).not.toContain("Expected Delivery Date");
  });

  it("opens the stored carrier-provided link for the correct production AWB", () => {
    const url = "https://tracker.shadowfax.in/#/track/MOCK42/Fwd/mocktoken";
    const linked = { ...booked, customer_track_url: url };
    expect(trackingUrl(linked, "production")).toBe(url);
    expect(trackingUrl(linked, "testing")).toBe(SHADOWFAX_TRACKING_PORTAL);
    vi.stubEnv("MODE", "production");
    const html = renderToStaticMarkup(createElement(DeliveryTracking, { order: linked }));
    expect(html).not.toContain('aria-label="Refresh Tracking"');
    expect(html).toContain("Track Order");
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("Copy the AWB to track on Shadowfax.");
    expect(html).not.toContain("Booking status");
    expect(html).not.toContain("Shipping method");
  });

  it("falls back to the official portal for missing, guessed, unsafe or mismatched links", () => {
    expect(trackingUrl(booked, "production")).toBe(SHADOWFAX_TRACKING_PORTAL);
    for (const url of ["javascript:alert(1)", "https://tracker.shadowfax.in.evil.test/#/track/MOCK42",
      "https://tracker.shadowfax.in/track/MOCK42", "https://tracker.shadowfax.in/#/track/OTHER",
      "http://tracker.shadowfax.in/#/track/MOCK42", "https://user@tracker.shadowfax.in/#/track/MOCK42",
      "https://tracker.shadowfax.in/?redirect=external/#/track/MOCK42"]) {
      expect(trackingUrl({ ...booked, customer_track_url: url }, "production")).toBe(SHADOWFAX_TRACKING_PORTAL);
    }
    expect(trackingUrl({ ...booked, carrier: "another-carrier" }, "production")).toBeNull();
    expect(trackingUrl(base, "production")).toBeNull();
    expect(trackingUrl({ ...booked, logistics: { ...booked.logistics, status: "cancelled_by_customer" } }, "production")).toBeNull();
    vi.stubEnv("MODE", "production");
    const html = renderToStaticMarkup(createElement(DeliveryTracking, { order: booked }));
    expect(html).toContain(`href="${SHADOWFAX_TRACKING_PORTAL}"`);
    expect(html).toContain("Copy the AWB to track on Shadowfax.");
  });

  it("renders order lists without requesting tracking and posts only to the admin refresh route", async () => {
    for (const history of [true, false]) renderToStaticMarkup(createElement(ShipmentSummary, { order: booked, history }));
    expect(api.post).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
    api.post.mockResolvedValueOnce({ data: normalized });
    expect(await orderApi.refreshTracking(base.id)).toEqual(normalized);
    expect(api.post).toHaveBeenCalledWith("/orders/mock/track/refresh", {}, { timeout: 20000 });
    api.post.mockRejectedValueOnce(new Error("Offline"));
    await expect(orderApi.refreshTracking(base.id)).rejects.toThrow("Offline");
    api.post.mockResolvedValueOnce({ data: { ...normalized, order_id: "wrong" } });
    await expect(orderApi.refreshTracking(base.id)).rejects.toThrow("Unexpected");
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
  });

  it("retains status, invoice and cancellation routing", async () => {
    api.patch.mockResolvedValueOnce({ data: {} });
    await orderApi.updateOrderStatus("mock", { status: "processing", deliveryCity: "Kolkata" });
    expect(api.patch).toHaveBeenCalledWith("/orders/mock/status", { status: "processing", deliveryCity: "Kolkata" });
    await orderApi.cancelOrder("mock");
    expect(api.put).toHaveBeenCalledWith("/orders/mock/cancel", {});
    expect(canDownloadInvoice("processing")).toBe(true);
    expect(canDownloadInvoice("out for delivery")).toBe(true);
    expect(canDownloadInvoice("cancelled")).toBe(false);
  });

  it("shows Track Order link only on customer history when tracking URL is valid", () => {
    const tableHtml = renderToStaticMarkup(createElement(ShipmentSummary, { order: booked }));
    expect(tableHtml).toContain("AWB MOCK42");
    expect(tableHtml).not.toContain("Track Order");

    const historyHtml = renderToStaticMarkup(createElement(ShipmentSummary, { order: booked, history: true }));
    expect(historyHtml).toContain("Track Order");
    expect(historyHtml).toContain(SHADOWFAX_TRACKING_PORTAL);

    const cancelledHistoryHtml = renderToStaticMarkup(
      createElement(ShipmentSummary, { order: { ...booked, status: "cancelled" }, history: true }),
    );
    expect(cancelledHistoryHtml).not.toContain("Track Order");
  });

  it("keeps tracking details visible for returning shipments while hiding forward estimates", () => {
    const returningOrder: Order = {
      ...booked,
      status: "returning",
      logistics: { awb_number: "MOCK42", status: "rto" },
    };
    const view = shipmentView(returningOrder);
    expect(view.status).toBe("Returning to origin");
    expect(view.terminal).toBe(false);
    expect(view.expected).toBeNull();

    const html = renderToStaticMarkup(createElement(DeliveryTracking, { order: returningOrder }));
    expect(html).not.toContain("Refresh Tracking");
    expect(html).toContain("Shadowfax staging");
    expect(html).toContain("Track Order");
    expect(html).toContain(SHADOWFAX_TRACKING_PORTAL);
    expect(html).not.toContain(BOOKED_EDD_UNAVAILABLE);
    expect(html).not.toContain("Expected Delivery Date");
  });

  it("handles preliminary vs verified booking EDDs, IST formatting, delivered date, and temporary API failure preservation", () => {
    // 1. Order Placed & Processing before booking show preliminary estimate separately (never as verified carrier date)
    const placedPreliminary: Order = {
      ...base,
      status: "placed",
      estimated_delivery_date: "2026-12-24",
      estimated_delivery_source: "configured_fallback",
    };
    const placedView = shipmentView(placedPreliminary);
    expect(placedView).toMatchObject({
      isPreliminary: true,
      expectedLabel: "Estimated Delivery Date (Preliminary)",
      expected: "Thursday, 24 December 2026",
    });
    const processingUnbookedView = shipmentView({ ...placedPreliminary, status: "processing" });
    expect(processingUnbookedView.expectedLabel).toBe("Estimated Delivery Date (Preliminary)");
    expect(processingUnbookedView.expected).toBe("Thursday, 24 December 2026");

    // 2. Placed without preliminary estimate shows nothing
    expect(shipmentView(base).expected).toBeNull();
    expect(shipmentView(base).deliveryValue).toBeNull();

    // 3. Immediate verified Shadowfax EDD during Processing after booking
    const processingBooked: Order = {
      ...booked,
      status: "processing",
      estimated_delivery_date: "2026-12-21",
      estimated_delivery_source: "shadowfax_booking",
    };
    const bookedHtml = renderToStaticMarkup(createElement(DeliveryTracking, { order: processingBooked }));
    expect(bookedHtml).toContain("Expected Delivery Date");
    expect(bookedHtml).toContain("Monday, 21 December 2026");
    expect(bookedHtml).not.toContain("Preliminary");
    expect(bookedHtml).not.toContain("<input");

    // 4. Out for delivery preserves messaging + latest verified Shadowfax EDD
    const ofdView = shipmentView({
      ...processingBooked,
      status: "out for delivery",
      logistics: { ...booked.logistics, status: "ofd" },
    });
    expect(ofdView).toMatchObject({
      status: "Out for delivery",
      expectedLabel: "Expected Delivery Date",
      expected: "Monday, 21 December 2026",
    });

    // 5. IST rollover formatting across UTC midnight & Firestore timestamp / string formats
    const utcLate = parseDeliveryDate("2026-12-20T20:00:00Z"); // 2026-12-21 01:30 AM IST
    expect(utcLate && formatDeliveryDate(utcLate)).toBe("Monday, 21 December 2026");
    expect(parseDeliveryDate("2026-12-21 14:15:00")).not.toBeNull();
    expect(parseDeliveryDate({ _seconds: Math.floor(Date.parse("2026-12-21T00:00:00Z") / 1000) })).not.toBeNull();

    // 6. Temporary API failure preserves last valid carrier-provided date
    const failedRefresh: TrackingInfo = {
      ...normalized,
      refresh: "failed",
      estimated_delivery_date: null,
      last_tracking_event: { status: "In Transit", status_code: "recd_at_fwd_hub", timestamp: scan },
    };
    const preservedAfterFail = applyTracking(processingBooked, failedRefresh);
    expect(preservedAfterFail.estimated_delivery_date).toBe("2026-12-21");
    expect(shipmentView(preservedAfterFail, failedRefresh).expected).toBe("Monday, 21 December 2026");

    // Null EDD on refresh does not wipe out existing verified EDD
    const nullEddRefresh: TrackingInfo = { ...normalized, refresh: "ok", estimated_delivery_date: null };
    const preservedAfterNull = applyTracking(processingBooked, nullEddRefresh);
    expect(preservedAfterNull.estimated_delivery_date).toBe("2026-12-21");
    expect(shipmentView(preservedAfterNull, nullEddRefresh).expected).toBe("Monday, 21 December 2026");

    // mergeRefreshedOrder adopts revised valid carrier EDD cleanly, while resisting partial AWB/EDD regressions
    const revised: Order = { ...processingBooked, estimated_delivery_date: "2026-12-22", estimated_delivery_source: "shadowfax_webhook" };
    expect(mergeRefreshedOrder(processingBooked, revised).estimated_delivery_date).toBe("2026-12-22");
    const staleIncomplete: Order = { ...booked, estimated_delivery_date: null };
    expect(mergeRefreshedOrder(processingBooked, staleIncomplete).estimated_delivery_date).toBe("2026-12-21");

    // 7. Delivered order hides forward EDD and displays Actual Delivery Date in IST
    const deliveredOrder: Order = {
      ...processingBooked,
      status: "delivered",
      deliveredDate: "2026-12-21T10:30:00Z",
      logistics: { ...booked.logistics, status: "delivered", milestone_sources: { deliveredDate: "shadowfax" } },
    };
    const deliveredView = shipmentView(deliveredOrder);
    expect(deliveredView.expected).toBeNull();
    expect(deliveredView.actualDelivery).toBe("Monday, 21 December 2026");
    expect(deliveredView.expectedLabel).toBe("Actual Delivery Date");
    const deliveredHtml = renderToStaticMarkup(createElement(DeliveryTracking, { order: deliveredOrder }));
    expect(deliveredHtml).toContain("Actual Delivery Date");
    expect(deliveredHtml).toContain("Monday, 21 December 2026");
    expect(deliveredHtml).not.toContain("Expected Delivery Date");

    // 8. Lost / Cancelled / Returned never display forward EDD or Actual Delivery Date
    for (const exceptionOrder of [
      { ...deliveredOrder, status: "cancelled" as const },
      { ...deliveredOrder, status: "returned" as const },
      { ...deliveredOrder, status: "lost" as const },
      { ...deliveredOrder, logistics: { ...deliveredOrder.logistics, status: "lost" } },
    ]) {
      const excView = shipmentView(exceptionOrder);
      expect(excView.expected).toBeNull();
      expect(excView.actualDelivery).toBeNull();
      expect(excView.deliveryValue).toBeNull();
    }
  });

  it("renders cancellation restock notice only when restock is confirmed", () => {
    const unconfirmed = renderToStaticMarkup(
      createElement(OrderCancellationNotice, { order: { restocked: false } }),
    );
    expect(unconfirmed).toContain("Verify stock in Stock Management.");
    expect(unconfirmed).not.toContain("Restocked");

    const confirmed = renderToStaticMarkup(
      createElement(OrderCancellationNotice, {
        order: { restocked: true },
        cancelledDateText: "15 December 2026 at 9:30 pm",
      }),
    );
    expect(confirmed).toContain("Cancelled on 15 December 2026 at 9:30 pm.");
    expect(confirmed).toContain("Reserved items have been restocked to inventory.");
    expect(confirmed).toContain("Restocked");

    const preCutover = renderToStaticMarkup(
      createElement(OrderCancellationNotice, {
        order: { restocked: true, warehouseRestockReviewRequired: true },
      }),
    );
    expect(preCutover).toContain("Check the physical stock returned for this pre-cutover order");
    expect(preCutover).not.toContain("Restocked");
  });
});
