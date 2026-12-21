import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliveryTracking } from "../../components/admin/DeliveryTracking";
import { ShippingLabelPanel } from "../../components/admin/ShippingLabelPanel";
import { OrderShippingLabelAction } from "../../components/admin/OrderShippingLabelAction";
import { orderApi } from "../../services/api/orderApi";
import type { Order, TrackingInfo } from "../../types/order";
import { fetchShippingLabelPdf, isTrustedLabelUrl, labelEligibility, labelGenerationError, parseShippingLabel, shippingLabelFilename } from "../shippingLabel";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("../../services/api/api", () => ({ default: api }));
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllGlobals());

const booked: Order = { id: "order-document-id", userId: "test-user", status: "processing", total_amount: 500,
  carrier: "Shadowfax", shipmentBooking: { state: "booked" }, tracking_number: "SFXTEST42",
  logistics: { awb_number: "SFXTEST42", carrier: "Shadowfax", status: "assigned_for_pickup" },
  estimated_delivery_date: "2027-01-03", estimated_delivery_source: "shadowfax_booking" };
const label = { orderId: booked.id, awb: "SFXTEST42", fileType: "pdf" as const,
  labelUrl: "https://storage.googleapis.com/mock-labels/shipment.pdf?signature=synthetic" };

describe("Shipping label eligibility", () => {
  it.each(["new", "assigned_for_pickup", "assigned_for_seller_pickup", ""])("allows a booked processing shipment with pre-pickup code %s", code => {
    expect(labelEligibility({ ...booked, logistics: { ...booked.logistics, status: code } })).toBeNull();
  });
  it.each(["placed", "shipped", "out for delivery", "delivered", "cancelled", "lost", "returning", "return requested", "returned"] as const)("blocks %s orders", status => {
    expect(labelEligibility({ ...booked, status })).not.toBeNull();
  });
  it.each(["picked", "ofd", "delivered", "cancelled", "lost", "rto", "rts_d", "recd_at_fwd_hub", "unknown"])("blocks carrier code %s even if order says processing", status => {
    expect(labelEligibility({ ...booked, logistics: { ...booked.logistics, status } })).not.toBeNull();
  });
  it("blocks missing, malformed and conflicting AWBs", () => {
    for (const awb of ["", "x", "bad/awb", "bad awb"]) {
      expect(labelEligibility({ ...booked, tracking_number: awb, logistics: { ...booked.logistics, awb_number: awb } })).not.toBeNull();
    }
    expect(labelEligibility({ ...booked, tracking_number: "SFXOTHER" })).not.toBeNull();
  });
  it.each(["pending", "rejected", "review"] as const)("blocks unconfirmed %s bookings", state => {
    expect(labelEligibility({ ...booked, shipmentBooking: { state } })).not.toBeNull();
  });
  it("blocks other carriers and persisted pickup evidence", () => {
    expect(labelEligibility({ ...booked, carrier: "Other" })).not.toBeNull();
    expect(labelEligibility({ ...booked, logistics: { ...booked.logistics, picked_at: "2026-12-17T00:00:00Z" } })).not.toBeNull();
    expect(labelEligibility({ ...booked, shippedDate: "2026-12-17T00:00:00Z", logistics: { ...booked.logistics, milestone_sources: { shippedDate: "shadowfax" } } })).not.toBeNull();
  });
  it("blocks matching current pickup evidence, but ignores another order's tracking", () => {
    const tracking = { order_id: booked.id, tracking_number: label.awb, order_status: "shipped", pickup_confirmed: true } as TrackingInfo;
    expect(labelEligibility(booked, tracking)).not.toBeNull();
    expect(labelEligibility(booked, { ...tracking, order_id: "other" })).toBeNull();
  });
  it("renders generation only as enabled for eligible orders and preserves the existing tracking/EDD section", () => {
    const html = renderToStaticMarkup(createElement(DeliveryTracking, { order: booked }));
    expect(html).toContain("Generate Shipping Label");
    expect(html).toContain("Track Order");
    expect(html).toContain("Expected Delivery Date");
    expect(html).not.toContain("Preview Label");
    const ineligible = renderToStaticMarkup(createElement(ShippingLabelPanel, { order: { ...booked, status: "shipped" } }));
    expect(ineligible).toContain('disabled=""');
    expect(ineligible).toContain("Available after processing and before courier pickup.");
    const transition = renderToStaticMarkup(createElement(DeliveryTracking, { order: booked, showShippingLabel: false }));
    expect(transition).not.toContain("Generate Shipping Label");
    expect(transition).toContain("Track Order");
  });
  it("renders a separate labeled print button for eligible orders and no action for ineligible shipments", () => {
    const html = renderToStaticMarkup(createElement(OrderShippingLabelAction, { order: booked }));
    expect(html).toContain("Print Shipping Label</button>");
    expect(html).toContain(`aria-label="Print Shipping Label for order ${booked.id}"`);
    expect(html).not.toContain('disabled=""');
    expect(renderToStaticMarkup(createElement(OrderShippingLabelAction, { order: booked, disabled: true }))).toContain('disabled=""');
    expect(renderToStaticMarkup(createElement(OrderShippingLabelAction, { order: { ...booked, status: "shipped" } }))).toBe("");
    expect(renderToStaticMarkup(createElement(OrderShippingLabelAction, { order: { ...booked, shipmentBooking: { state: "pending" } } }))).toBe("");
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe("Shipping label API contract and safe PDF handling", () => {
  it("posts only the Firestore order ID and empty payload using a 45-second timeout and abort signal", async () => {
    api.post.mockResolvedValue({ data: { ...label, secret: "ignored" } });
    const controller = new AbortController();
    expect(await orderApi.generateShippingLabel(booked.id, label.awb, controller.signal)).toEqual(label);
    expect(api.post).toHaveBeenCalledExactlyOnceWith(`/orders/${booked.id}/shipping-label`, {}, { timeout: 45000, signal: controller.signal, skipRemoteFallback: true });
  });
  it.each([null, { data: label }, { ...label, orderId: "other" }, { ...label, awb: "OTHER123" }, { ...label, fileType: "prn" }, { ...label, labelUrl: "https://evil.invalid/a.pdf" }])("rejects invalid or mismatched responses", data => {
    expect(() => parseShippingLabel(data, booked.id, label.awb)).toThrow("invalid");
  });
  it.each(["http://storage.googleapis.com/bucket/file.pdf", "https://storage.googleapis.com.evil.invalid/bucket/file.pdf", "https://user@storage.googleapis.com/bucket/file.pdf", "https://storage.googleapis.com/bucket/", "https://storage.googleapis.com/bucket/file.pdf#fragment", "https://storage.googleapis.com/bucket/white space.pdf", "javascript:alert(1)"])("rejects unsafe URL %s", url => {
    expect(isTrustedLabelUrl(url)).toBe(false);
  });
  it("accepts a matching signed Google Cloud Storage object URL and retains the exact value", () => {
    expect(parseShippingLabel(label, booked.id, label.awb)).toEqual(label);
    expect(shippingLabelFilename(label.awb)).toBe("SFXTEST42_label.pdf");
  });
  it("downloads exactly the original PDF bytes without forwarding credentials, following redirects or caching", async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 255, 0, 100]);
    const fetcher = vi.fn().mockResolvedValue(new Response(bytes, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    const blob = await fetchShippingLabelPdf(label, signal);
    expect(blob.type).toBe("application/pdf");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    expect(fetcher).toHaveBeenCalledWith(label.labelUrl, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store", signal });
  });
  it.each([400, 401, 403, 404, 410])("detects inaccessible label HTTP %s", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(fetchShippingLabelPdf(label)).rejects.toMatchObject({ kind: "inaccessible" });
  });
  it("rejects an HTML response rather than displaying it as a PDF", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>not a PDF</html>")));
    await expect(fetchShippingLabelPdf(label)).rejects.toMatchObject({ kind: "pdf" });
  });
  it("propagates CORS/network failure for the native PDF fallback", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(fetchShippingLabelPdf(label)).rejects.toThrow("Failed to fetch");
  });
  it.each([400, 401, 403, 404, 409, 502, 503, 504])("sanitizes carrier errors HTTP %s", status => {
    const message = labelGenerationError({ response: { status, data: { message: "SECRET" } } });
    expect(message).not.toContain("SECRET");
    expect(message.length).toBeGreaterThan(10);
  });
  it("reports a network timeout without exposing the error", () => {
    expect(labelGenerationError({ code: "ECONNABORTED" })).toContain("timed out");
  });
});
