import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderProgress } from "../../components/admin/OrderProgress";
import type { Order, OrderStatus, TrackingInfo } from "../../types/order";
import { orderProgress, canManuallySetStatus, isShadowfaxManaged, manualStatusOptions, verifiedCarrierDate } from "../orderProgress";
import { applyTracking, shipmentView } from "../shipment";

const created = "2027-01-10T01:00:00.000Z";
const processing = "2027-01-10T02:00:00.000Z";
const shipped = "2027-01-10T03:00:00.000Z";
const ofd = "2027-01-11T04:00:00.000Z";
const delivered = "2027-01-11T05:00:00.000Z";
const base: Order = { id: "order", userId: "owner", total_amount: 500, status: "placed", createdAt: created, carrier: "Shadowfax" };
const booked: Order = { ...base, status: "processing", processingDate: processing, shipmentBooking: { state: "booked" },
  logistics: { awb_number: "MOCK", status: "new" } };
const fixture = (overrides: Partial<TrackingInfo> = {}): TrackingInfo => ({
  order_id: "order", tracking_number: "MOCK", order_status: "Out for Delivery", carrier: "Shadowfax",
  status: "Out for delivery", status_code: "ofd", customer_track_url: null, estimated_delivery_date: null,
  logistics: { awb_number: "MOCK", milestone_sources: { shippedDate: "shadowfax", outForDeliveryDate: "shadowfax" } },
  last_tracking_event: { status: "Out for delivery", status_code: "ofd", timestamp: ofd },
  pickup_confirmed: true, picked_at: shipped, shippedDate: shipped, outForDeliveryDate: ofd,
  history: [], refresh: "ok", ...overrides,
});

describe("Five-stage Inventory progress", () => {
  it.each([["processing", 25], ["shipped", 50], ["out for delivery", 75]] as const)(
    "shows a verified delivery estimate inside the %s progress card without changing progress", (status, percent) => {
      const order: Order = { ...booked, status, estimated_delivery_date: "2027-01-12",
        estimated_delivery_source: "shadowfax_tracking", logistics: { ...booked.logistics,
          status: status === "processing" ? "new" : status === "shipped" ? "picked" : "ofd" } };
      const html = renderToStaticMarkup(createElement(OrderProgress, { order }));
      expect(html).toContain("Expected Delivery Date");
      expect(html).toContain("Tuesday, 12 January 2027");
      expect(html).toContain(`aria-valuenow="${percent}"`);
    },
  );

  it("shows a pending message for booked legacy orders without a verified estimate", () => {
    const order = { ...booked, estimated_delivery_date: "2027-01-12", estimated_delivery_source: "configured_fallback" };
    const html = renderToStaticMarkup(createElement(OrderProgress, { order }));
    expect(html).toContain("Delivery date will be updated soon");
    expect(html).not.toContain("Tuesday, 12 January 2027");
    expect(html).toContain('aria-valuenow="25"');
  });

  it("replaces the expected date with a verified actual delivery date once delivered", () => {
    const order: Order = { ...booked, status: "delivered", deliveredDate: delivered,
      estimated_delivery_date: "2027-01-12", estimated_delivery_source: "shadowfax_booking",
      logistics: { ...booked.logistics, status: "delivered", milestone_sources: { deliveredDate: "shadowfax" } } };
    const html = renderToStaticMarkup(createElement(OrderProgress, { order }));
    expect(html).toContain("Actual Delivery Date");
    expect(html).toContain("Monday, 11 January 2027");
    expect(html).not.toContain("Tuesday, 12 January 2027");
    expect(html).toContain('aria-valuenow="100"');
  });

  it.each([
    ["placed", 0], ["processing", 25], ["shipped", 50], ["out for delivery", 75], ["delivered", 100],
  ] as const)("maps %s to %s percent", (status, percent) => {
    const progress = orderProgress({ ...base, status });
    expect(progress.percent).toBe(percent);
    expect(progress.steps.filter(step => step.reached)).toHaveLength(percent / 25 + 1);
    expect(progress.steps[0].timestamp).toContain("6:30");
    for (const step of progress.steps.slice(1)) expect(step.timestamp).toBe(step.reached ? "Time unavailable" : "Pending");
  });

  it("uses the creation timestamp, processing timestamp, and persisted provenance in IST", () => {
    const order = applyTracking(booked, fixture({ order_status: "Delivered", deliveredDate: delivered,
      last_tracking_event: { status: "Delivered", status_code: "delivered", timestamp: delivered },
      logistics: { awb_number: "MOCK", milestone_sources: { shippedDate: "shadowfax", outForDeliveryDate: "shadowfax", deliveredDate: "shadowfax" } } }));
    expect(orderProgress(order).steps.map(s => s.timestamp)).toEqual([
      expect.stringContaining("6:30"), expect.stringContaining("7:30"), expect.stringContaining("8:30"),
      expect.stringContaining("9:30"), expect.stringContaining("10:30"),
    ]);
    expect(orderProgress(order).percent).toBe(100);
  });

  it("does not use booking or unverified dates as pickup proof", () => {
    expect(orderProgress({ ...booked, shippedDate: shipped, deliveredDate: delivered, updated_at: ofd }).percent).toBe(25);
    expect(orderProgress({ ...booked, status: "shipped", shippedDate: shipped }).steps[2].timestamp).toBe("Pending");
    expect(orderProgress({ ...booked, status: "shipped", shippedDate: shipped,
      logistics: { ...booked.logistics, status: "picked" } }).steps[2].timestamp).toBe("Time unavailable");
    expect(orderProgress({ ...booked, shipmentBooking: { state: "rejected" }, status: "placed", processingDate: null }).percent).toBe(0);
    expect(orderProgress({ ...booked, logistics: { ...booked.logistics, picked_at: "2027-01-10" } }).percent).toBe(25);
  });

  it("recognizes a genuine legacy pickup timestamp but never an unrelated scan", () => {
    const legacy = { ...booked, status: "shipped" as const, logistics: { ...booked.logistics, picked_at: { _seconds: Date.parse(shipped) / 1000 } } };
    expect(orderProgress(legacy).steps[2].timestamp).toContain("8:30");
    expect(orderProgress({ ...legacy, status: "delivered", deliveredDate: delivered,
      last_tracking_event: { status: "At hub", status_code: "recd_at_fwd_hub", timestamp: delivered } }).steps[4].timestamp).toBe("Time unavailable");
  });

  it("preserves a verified OFD milestone through failed attempts and delivery retries", () => {
    const inDelivery = applyTracking(booked, fixture());
    const failed = applyTracking(inDelivery, fixture({ order_status: "Shipped", status_code: "nc", status: "Not contactable",
      outForDeliveryDate: null, logistics: { awb_number: "MOCK" }, last_tracking_event: { status: "Not contactable", status_code: "nc", timestamp: delivered } }));
    expect(failed.status).toBe("shipped");
    expect(orderProgress(failed).percent).toBe(75);
    expect(failed.outForDeliveryDate).toBe(ofd);
    expect(failed.logistics?.status).toBe("nc");
    expect(applyTracking(failed, fixture()).outForDeliveryDate).toBe(ofd);
  });

  it("merges late persisted pickup evidence without rolling back a newer scan", () => {
    const newer: Order = { ...booked, status: "out for delivery", outForDeliveryDate: ofd,
      logistics: { awb_number: "MOCK", status: "ofd", last_updated: ofd, milestone_sources: { outForDeliveryDate: "shadowfax" } } };
    const older = fixture({ order_status: "Shipped", status_code: "picked", status: "Picked up", refresh: "failed",
      outForDeliveryDate: null, logistics: { awb_number: "MOCK", milestone_sources: { shippedDate: "shadowfax" } },
      last_tracking_event: { status: "Picked up", status_code: "picked", timestamp: shipped } });
    const merged = applyTracking(newer, older);
    expect(merged.status).toBe("out for delivery");
    expect(merged.logistics?.status).toBe("ofd");
    expect(merged.shippedDate).toBe(shipped);
    expect(merged.outForDeliveryDate).toBe(ofd);
    expect(orderProgress(merged).percent).toBe(75);
    expect(applyTracking(merged, { ...older, order_id: "other" })).toBe(merged);
    expect(applyTracking(merged, { ...older, tracking_number: "OTHER" })).toBe(merged);
  });

  it("does not overwrite verified timestamps using stale, duplicate, or unverified data", () => {
    const saved = applyTracking(booked, fixture());
    const duplicate = applyTracking(saved, fixture());
    expect(duplicate.outForDeliveryDate).toBe(ofd);
    expect(duplicate.shippedDate).toBe(shipped);
    const stale = applyTracking(duplicate, fixture({ order_status: "Processing", outForDeliveryDate: delivered,
      last_tracking_event: { status: "New", status_code: "new", timestamp: created } }));
    expect(stale.status).toBe("out for delivery");
    expect(stale.outForDeliveryDate).toBe(ofd);
    const unverified = applyTracking(stale, fixture({ deliveredDate: delivered, logistics: { awb_number: "MOCK" } }));
    expect(verifiedCarrierDate(unverified, "deliveredDate")).toBeNull();
  });

  it.each(["cancelled", "lost", "returning", "returned", "return requested"] as const)(
    "never displays completed delivery for an exceptional %s order", status => {
      const order = { ...applyTracking(booked, fixture()), status, deliveredDate: delivered,
        logistics: { awb_number: "MOCK", milestone_sources: { shippedDate: "shadowfax", outForDeliveryDate: "shadowfax", deliveredDate: "shadowfax" } } };
      expect(orderProgress(order).percent).toBe(75);
      expect(orderProgress(order).steps[4]).toMatchObject({ reached: false, timestamp: "Pending" });
    },
  );

  it("retains manual non-Shadowfax timestamps and does not require courier provenance", () => {
    const other: Order = { ...base, carrier: "Other", tracking_number: "GENERIC", status: "out for delivery",
      shippedDate: shipped, outForDeliveryDate: ofd };
    expect(isShadowfaxManaged(other)).toBe(false);
    expect(orderProgress(other).percent).toBe(75);
    expect(orderProgress(other).steps[2].timestamp).toContain("8:30");
    expect(canManuallySetStatus(other, "delivered")).toBe(true);
  });

  it("does not mark delivery completed when a saved carrier exception conflicts with the order status", () => {
    const order = { ...applyTracking(booked, fixture()), status: "delivered" as const,
      deliveredDate: delivered, logistics: { awb_number: "MOCK", status: "lost",
        milestone_sources: { shippedDate: "shadowfax", outForDeliveryDate: "shadowfax", deliveredDate: "shadowfax" } } };
    expect(orderProgress(order).percent).toBe(75);
    expect(orderProgress(order).steps[4].timestamp).toBe("Pending");
    expect(shipmentView(order).status).toBe("Lost");
  });

  it("uses reliable ownership evidence, not generic tracking numbers", () => {
    expect(isShadowfaxManaged({ tracking_number: "SF123" })).toBe(false);
    for (const order of [
      { carrier: "Shadowfax" }, { logistics: { carrier: "shadowfax" } }, { shipmentBooking: { state: "review" as const } },
      { logistics: { milestone_sources: { outForDeliveryDate: "shadowfax" } } },
      { tracking_number: "MOCK", customer_track_url: "https://tracker.shadowfax.in/#/track/MOCK/Fwd/token" },
    ]) {
      expect(isShadowfaxManaged(order)).toBe(true);
      const statuses: OrderStatus[] = ["processing", "shipped", "out for delivery", "delivered", "cancelled", "returned"];
    expect(manualStatusOptions(order, statuses)).not.toContain("shipped");
    expect(manualStatusOptions(order, statuses)).not.toContain("returned");
    }
  });

  it("renders the unchanged circular five-step layout with a 75% progress line", () => {
    const html = renderToStaticMarkup(createElement(OrderProgress, { order: applyTracking(booked, fixture()) }));
    expect(html.match(/<li /g)).toHaveLength(5);
    expect(html).toContain("Out for Delivery");
    expect(html).toContain('aria-valuenow="75"');
    expect(html).toContain("width:75%");
    expect(html).toContain("grid-cols-5");
  });
});

describe("Distributor orders do not have shipping progress", () => {
  it("does not render delivery milestones or carrier actions and only permits cancellation/return", () => {
    const order: Order = {...base, orderChannel:"offline", distributorId:"dist-1"};
    expect(renderToStaticMarkup(createElement(OrderProgress, {order}))).toBe("");
    expect(canManuallySetStatus(order,"processing")).toBe(false);
    expect(canManuallySetStatus(order,"shipped")).toBe(false);
    expect(canManuallySetStatus(order,"delivered")).toBe(false);
    expect(canManuallySetStatus(order,"cancelled")).toBe(true);
    expect(canManuallySetStatus(order,"returned")).toBe(true);
    expect(canManuallySetStatus({...order,status:"returned"},"cancelled")).toBe(false);
  });
});
