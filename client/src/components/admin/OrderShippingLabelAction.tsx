import { useEffect, useRef, useState } from "react";
import { Printer, Loader2 } from "lucide-react";
import { toast } from "react-toastify";
import { orderApi } from "../../services/api/orderApi";
import type { Order } from "../../types/order";
import { awbOf } from "../../utils/shipment";
import { fetchShippingLabelPdf, labelEligibility, labelGenerationError, ShippingLabelError } from "../../utils/shippingLabel";
import type { ShippingLabel } from "../../utils/shippingLabel";
import { printPdf } from "../../utils/printPdf";

const buttonStyle = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-700 whitespace-nowrap hover:bg-blue-100 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50";

export function OrderShippingLabelAction({ order, disabled = false }: { order: Order; disabled?: boolean }) {
  if (labelEligibility(order)) return null;
  return <PrintLabelSession key={JSON.stringify([order.id, awbOf(order)])} order={order} disabled={disabled} />;
}

function PrintLabelSession({ order, disabled }: { order: Order; disabled: boolean }) {
  const [pending, setPending] = useState(false);
  const [fallback, setFallback] = useState<ShippingLabel | null>(null);
  const operation = useRef<AbortController | null>(null);
  const orderNumber = order.orderNumber || order.id;

  useEffect(() => () => {
    const active = operation.current;
    operation.current = null;
    active?.abort();
  }, []);

  const handlePrint = async () => {
    if (disabled || operation.current || labelEligibility(order)) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending(true);
    const active = () => operation.current === controller && !controller.signal.aborted;
    try {
      const label = await orderApi.generateShippingLabel(order.id, awbOf(order), controller.signal);
      if (!active()) return;
      let pdf: Blob;
      try {
        pdf = await fetchShippingLabelPdf(label, controller.signal);
      } catch (error) {
        if (!active()) return;
        // Signed storage may not permit a cross-origin fetch. Do not proxy or
        // re-generate the label: offer its validated native PDF link instead.
        if (error instanceof TypeError) {
          setFallback(label);
          toast.info("Select Print Shipping Label again and use the PDF viewer's print controls.");
        } else if (error instanceof ShippingLabelError) {
          toast.error("The shipping label PDF could not be opened. Try again.");
        } else {
          toast.error("Unable to prepare the shipping label for printing. Try again.");
        }
        return;
      }
      if (!active()) return;
      try {
        await printPdf(pdf, "Shipping label print preview", controller.signal);
      } catch {
        if (active()) {
          setFallback(label);
          toast.info("Select Print Shipping Label again and use the PDF viewer's print controls.");
        }
      }
    } catch (error) {
      if (active()) toast.error(labelGenerationError(error));
    } finally {
      if (active()) {
        operation.current = null;
        setPending(false);
      }
    }
  };

  if (fallback && !disabled) {
    return <a href={fallback.labelUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
      aria-label={`Print Shipping Label for order ${orderNumber}`} title="Open the original PDF and select Print"
      className={buttonStyle} onClick={() => setFallback(null)}>
      <Printer size={14} aria-hidden /> Print Shipping Label
    </a>;
  }
  return <button type="button" onClick={handlePrint} disabled={disabled || pending}
    aria-label={`Print Shipping Label for order ${orderNumber}`} aria-busy={pending} className={buttonStyle}>
    {pending ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Printer size={14} aria-hidden />}
    {pending ? "Preparing Label..." : "Print Shipping Label"}
  </button>;
}
