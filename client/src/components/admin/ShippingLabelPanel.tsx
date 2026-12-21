import { useEffect, useRef, useState } from "react";
import { FileText, Loader2, Printer, RefreshCw } from "lucide-react";
import type { Order, TrackingInfo } from "../../types/order";
import { orderApi } from "../../services/api/orderApi";
import { awbOf } from "../../utils/shipment";
import { labelEligibility, labelGenerationError } from "../../utils/shippingLabel";
import type { ShippingLabel } from "../../utils/shippingLabel";

// A replacement shipment never inherits a previous label or pending request.
export function ShippingLabelPanel({ order, tracking }: { order: Order; tracking?: TrackingInfo }) {
  return <ShippingLabelSession key={JSON.stringify([order.id, awbOf(order)])} order={order} tracking={tracking} />;
}

function ShippingLabelSession({ order, tracking }: { order: Order; tracking?: TrackingInfo }) {
  const [label, setLabel] = useState<ShippingLabel | null>(null);
  const [pending, setPending] = useState<"generate" | null>(null);
  const [message, setMessage] = useState("");
  const operation = useRef<AbortController | null>(null);
  const eligibility = labelEligibility(order, tracking);
  const awb = awbOf(order);

  useEffect(() => () => {
    const active = operation.current;
    operation.current = null;
    active?.abort();
  }, []);

  const generate = async () => {
    if (eligibility || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending("generate");
    setMessage("");
    setLabel(null);
    try {
      const result = await orderApi.generateShippingLabel(order.id, awb, controller.signal);
      if (operation.current === controller && !controller.signal.aborted) setLabel(result);
    } catch (error: unknown) {
      if (operation.current === controller) setMessage(labelGenerationError(error));
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setPending(null);
      }
    }
  };

  return (
    <section aria-label="Shipping Label" className="mt-4 border-t border-gray-100 pt-4">
      <h4 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
        <FileText size={17} className="text-gray-500" aria-hidden /> Shipping Label
      </h4>
      {!label ? (
        <div className="mt-2">
          <button type="button" onClick={generate} disabled={Boolean(eligibility) || pending !== null}
            className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto">
            {pending === "generate" ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <FileText size={16} aria-hidden />}
            {pending === "generate" ? "Generating shipping label..." : message && !eligibility ? "Retry Shipping Label" : "Generate Shipping Label"}
          </button>
          {eligibility && <p className="mt-2 text-xs text-gray-500">{eligibility}</p>}
        </div>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <a href={label.labelUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
              className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 sm:flex-none"
              title="Open the original PDF and use the browser print controls">
              <Printer size={15} aria-hidden /> Print Label
            </a>
          </div>
          <p className="mt-2 text-xs text-gray-500">Open the PDF and select your connected USB or Wi-Fi printer using its print controls.</p>
          {!eligibility ? (
            <button type="button" onClick={generate} disabled={pending !== null}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50">
              <RefreshCw size={13} aria-hidden /> Regenerate Label if link no longer opens
            </button>
          ) : <p className="mt-2 text-xs text-gray-500">The existing label is available in this session. New generation is no longer eligible.</p>}
        </>
      )}
      {message && <p role="alert" className="mt-2 text-xs text-amber-700">{message}</p>}
    </section>
  );
}
