import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Truck } from "lucide-react";
import { toast } from "react-toastify";
import type { Order, Shipment } from "../../types/order";
import { SHADOWFAX_TRACKING_PORTAL, shipmentView } from "../../utils/shipment";
import { ShippingLabelPanel } from "./ShippingLabelPanel";

export function ShipmentSummary({ order, history = false }: {
  order: Shipment & { id: string; status: string }; history?: boolean;
}) {
  const view = shipmentView(order);
  if (!view.awb && !order.shipmentBooking) return null;
  const deliveryLine = view.actualDelivery
    ? `Actual Delivery Date: ${view.actualDelivery}`
    : view.expectedPending
      ? view.expected
      : view.expected
        ? `${view.isPreliminary ? "Estimated Delivery (Preliminary)" : "Expected Delivery Date"}: ${view.expected}`
        : null;
  return (
    <div className={`mt-1 whitespace-normal text-xs leading-5 text-gray-500 [overflow-wrap:anywhere] ${history ? "px-4 pb-2" : "max-w-48"}`}>
      <p>{view.partner && view.partner + " · "}{view.awb ? "AWB " + view.awb : view.booking}</p>
      {view.awb && <p className={view.exception ? "text-amber-700" : "capitalize text-gray-700"}>{view.status}</p>}
      {deliveryLine && <p>{deliveryLine}</p>}
      {history && view.url && <a className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline"
        href={view.url} target="_blank" rel="noopener noreferrer">Track Order <ExternalLink size={13} aria-hidden /></a>}
    </div>
  );
}

export function DeliveryTracking({ order, showShippingLabel = true }: {
  order: Order; showShippingLabel?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const view = shipmentView(order);

  useEffect(() => {
    if (window.location.hash === "#delivery-tracking") {
      document.getElementById("delivery-tracking")?.scrollIntoView({ block: "start" });
    }
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(view.awb);
      setCopied(true);
    } catch {
      toast.error("Unable to copy. Select the AWB to copy it manually.");
    }
  };

  const fields = [
    ["Shipment status", view.awb ? view.status : view.booking],
    ["Physical pickup", view.awb && !view.terminal && view.pickup === "Not confirmed" ? view.pickup : null],
    [view.expectedLabel || "Expected Delivery Date", view.deliveryValue],
    ["Last known location", view.location],
    ["Last carrier update", view.last],
    ["Delivery exception", view.exception ? view.remarks : null],
  ];
  return (
    <section id="delivery-tracking" className="min-w-0 scroll-mt-20 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-base font-bold text-gray-900">
          <Truck className="size-5 text-gray-500" aria-hidden /> Delivery &amp; Tracking
        </h3>
        {view.partner && <span className="text-xs font-medium text-gray-500">{view.partner}</span>}
      </div>
      <dl className="mt-3 grid grid-cols-1 gap-x-5 gap-y-2.5 text-sm sm:grid-cols-2">
        <div className="min-w-0 rounded-lg bg-gray-50 px-3 py-2 sm:col-span-2">
          <dt className="text-xs text-gray-500">AWB number</dt>
          <dd className="flex items-center justify-between gap-2">
            <span className="min-w-0 select-all break-all font-mono font-semibold">{view.awb || "Not assigned"}</span>
            {view.awb && <button type="button" onClick={copy} title="Copy AWB" aria-label={copied ? "AWB copied" : "Copy AWB"}
              className="grid size-8 shrink-0 place-items-center rounded-md text-gray-500 hover:bg-gray-200">
              {copied ? <Check size={15} className="text-emerald-600" /> : <Copy size={15} />}
            </button>}
          </dd>
        </div>
        {fields.map(([label, value]) => value && (
          <div key={label} className="min-w-0 [overflow-wrap:anywhere]">
            <dt className="text-xs text-gray-500">{label}</dt>
            <dd className={`mt-0.5 font-semibold ${view.exception && (label === "Delivery exception" || label === "Shipment status") ? "text-amber-700" : "text-gray-900"}`}>{value}</dd>
          </div>
        ))}
      </dl>
      {order.shipmentBooking?.state === "review" && <p className="mt-3 text-sm text-amber-700">Verify this booking in Shadowfax 360 before retrying.</p>}
      {view.awb && (view.url || !view.terminal) && <div className="mt-3 border-t border-gray-100 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          {view.url && <a href={view.url} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 sm:flex-none">
            Track Order <ExternalLink size={15} aria-hidden />
          </a>}
        </div>
        {view.url && import.meta.env.MODE !== "production" ? (
          <p className="mt-2 text-xs text-gray-500">Shadowfax staging: test AWBs are not available on the live tracker.</p>
        ) : view.url === SHADOWFAX_TRACKING_PORTAL ? (
          <p className="mt-2 text-xs text-gray-500">Copy the AWB to track on Shadowfax.</p>
        ) : null}
      </div>}
      {showShippingLabel && <ShippingLabelPanel order={order} />}
    </section>
  );
}
