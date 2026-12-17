import { useEffect, useRef, useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { Download, ExternalLink, Eye, FileText, Loader2, Printer, RefreshCw, X } from "lucide-react";
import type { Order, TrackingInfo } from "../../types/order";
import { orderApi } from "../../services/api/orderApi";
import { awbOf } from "../../utils/shipment";
import { fetchShippingLabelPdf, labelEligibility, labelGenerationError, ShippingLabelError, shippingLabelFilename } from "../../utils/shippingLabel";
import type { ShippingLabel } from "../../utils/shippingLabel";

const outline = "inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-gray-200 px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 sm:flex-none";

// A replacement shipment never inherits a previous label or pending request.
export function ShippingLabelPanel({ order, tracking }: { order: Order; tracking?: TrackingInfo }) {
  return <ShippingLabelSession key={JSON.stringify([order.id, awbOf(order)])} order={order} tracking={tracking} />;
}

function ShippingLabelSession({ order, tracking }: { order: Order; tracking?: TrackingInfo }) {
  const [label, setLabel] = useState<ShippingLabel | null>(null);
  const [pending, setPending] = useState<"generate" | "preview" | "download" | null>(null);
  const [message, setMessage] = useState("");
  const [fallback, setFallback] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  const preview = useRef<string | null>(null);
  const eligibility = labelEligibility(order, tracking);
  const awb = awbOf(order);

  useEffect(() => () => {
    const active = operation.current;
    operation.current = null;
    active?.abort();
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = null;
  }, []);

  const closePreview = () => {
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = null;
    setPreviewUrl(null);
  };

  const generate = async () => {
    if (eligibility || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending("generate");
    setMessage("");
    setFallback(false);
    setLabel(null);
    closePreview();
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

  const openPdf = async (action: "preview" | "download") => {
    if (!label || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending(action);
    setMessage("");
    setFallback(false);
    const timeout = window.setTimeout(() => controller.abort(), 25000);
    try {
      const blob = await fetchShippingLabelPdf(label, controller.signal);
      if (operation.current !== controller) return;
      if (controller.signal.aborted) throw new Error("PDF request cancelled");
      const url = URL.createObjectURL(blob);
      if (action === "preview") {
        if (preview.current) URL.revokeObjectURL(preview.current);
        preview.current = url;
        setPreviewUrl(url);
      } else {
        // Same byte-preserving object-URL pattern as invoice downloading.
        const link = document.createElement("a");
        try {
          link.href = url;
          link.download = shippingLabelFilename(label.awb);
          document.body.appendChild(link);
          link.click();
        } finally {
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      }
    } catch (error: unknown) {
      if (operation.current !== controller) return;
      if (error instanceof ShippingLabelError && (error.kind === "inaccessible" || error.kind === "invalid" || error.kind === "pdf")) {
        setLabel(null);
        closePreview();
        setMessage(error.kind === "inaccessible"
          ? "The label link has expired or is inaccessible. Generate a new label if still eligible."
          : "The carrier did not return a valid PDF. Generate a new label if still eligible.");
      } else {
        setFallback(true);
        setMessage(action === "preview"
          ? "PDF preview is unavailable. Open the original PDF in a new tab."
          : "Direct download is unavailable. Open the original PDF and use the browser's download control.");
      }
    } finally {
      window.clearTimeout(timeout);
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
            <button type="button" className={outline} disabled={pending !== null} onClick={() => openPdf("preview")}>
              {pending === "preview" ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Eye size={15} aria-hidden />}
              {pending === "preview" ? "Opening PDF..." : "Preview Label"}
            </button>
            <button type="button" className={outline} disabled={pending !== null} onClick={() => openPdf("download")}>
              {pending === "download" ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Download size={15} aria-hidden />}
              {pending === "download" ? "Downloading..." : "Download PDF"}
            </button>
            <a href={label.labelUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
              className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 sm:flex-none"
              title="Open the original PDF and use the browser print controls">
              <Printer size={15} aria-hidden /> Print Label
            </a>
          </div>
          <p className="mt-2 text-xs text-gray-500">Print opens the PDF in a new tab. Use its print controls.</p>
          {!eligibility ? (
            <button type="button" onClick={generate} disabled={pending !== null}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50">
              <RefreshCw size={13} aria-hidden /> Regenerate Label if link no longer opens
            </button>
          ) : <p className="mt-2 text-xs text-gray-500">The existing label is available in this session. New generation is no longer eligible.</p>}
        </>
      )}
      {message && <p role="alert" className="mt-2 text-xs text-amber-700">{message}</p>}
      {fallback && label && <a href={label.labelUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
        className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline">
        Open PDF in new tab <ExternalLink size={13} aria-hidden />
      </a>}
      {previewUrl && label && <Dialog open onClose={closePreview} className="relative z-50">
        <div className="fixed inset-0 bg-black/40" aria-hidden="true" />
        <div className="fixed inset-0 flex items-center justify-center p-3 sm:p-6">
          <DialogPanel className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 p-4">
              <DialogTitle className="font-semibold text-gray-900">Shipping Label · {label.awb}</DialogTitle>
              <button type="button" onClick={closePreview} className="rounded-lg p-2 text-gray-500 hover:bg-gray-100" aria-label="Close PDF preview"><X size={20} /></button>
            </div>
            <iframe title="Official shipping label PDF" src={previewUrl} className="h-[65vh] min-h-0 w-full bg-gray-50" />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 p-4 text-xs text-gray-600">
              <span>If the embedded PDF does not display, use the original PDF.</span>
              <a href={label.labelUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline">Open PDF in new tab <ExternalLink size={14} aria-hidden /></a>
            </div>
          </DialogPanel>
        </div>
      </Dialog>}
    </section>
  );
}
