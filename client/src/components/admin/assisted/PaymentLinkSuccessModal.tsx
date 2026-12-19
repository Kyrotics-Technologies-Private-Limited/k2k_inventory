import { useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { Check, CheckCircle2, Copy, MessageSquare, Send, X } from "lucide-react";
import type { AssistedOrderSummary } from "../../../types/order";
import {
  buildWhatsAppPaymentUrl,
  formatInr,
  formatIstDateTime,
  isTestModeEnvironment,
} from "../../../utils/assistedOrder";

interface Props {
  open: boolean;
  summary: AssistedOrderSummary | null;
  sendingSms: boolean;
  smsSent: boolean;
  onSendSms: () => void;
  onViewOrderDetails: () => void;
  onClose: () => void;
}

export function PaymentLinkSuccessModal({
  open,
  summary,
  sendingSms,
  smsSent,
  onSendSms,
  onViewOrderDetails,
  onClose,
}: Props) {
  const [copied, setCopied] = useState(false);

  if (!summary) return null;

  const shortUrl = summary.paymentLink?.shortUrl || "";
  const totalAmount = summary.pricingSnapshot?.total ?? 0;
  const whatsappUrl = buildWhatsAppPaymentUrl({
    phone: summary.customer?.phone,
    orderNumber: summary.orderNumber || summary.orderId,
    shortUrl,
    amount: totalAmount,
  });

  const handleCopy = () => {
    if (!shortUrl) return;
    navigator.clipboard.writeText(shortUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Dialog open={open} onClose={onClose} className="relative z-50">
      <div className="fixed inset-0 bg-slate-900/55 backdrop-blur-[1px]" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-3 sm:p-6">
        <DialogPanel className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
          <div className="px-6 py-4 bg-emerald-50 border-b border-emerald-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700 shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <DialogTitle className="text-base font-bold text-emerald-950">
                  Payment Link Generated
                </DialogTitle>
                <p className="text-xs text-emerald-800 mt-0.5">
                  Order saved in Awaiting Payment status. The payment link is sent to the customer by SMS.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isTestModeEnvironment() && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  Test Mode
                </span>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dialog"
                className="p-1 rounded-lg text-emerald-700/70 hover:bg-emerald-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-5 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Order Number</span>
                <span className="font-mono font-bold text-slate-900">
                  {summary.orderNumber || summary.orderId}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Customer Name</span>
                <span className="font-semibold text-slate-900">
                  {summary.customer?.name || "Customer"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Verified Phone</span>
                <span className="font-mono text-slate-800">
                  {summary.customer?.phone || "—"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Final Payable Amount</span>
                <span className="text-sm font-bold tabular-nums text-blue-700">
                  {formatInr(totalAmount)}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Order Status</span>
                <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                  {summary.status || "Awaiting Payment"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Link Expiration</span>
                <span className="font-medium text-slate-900">
                  {formatIstDateTime(summary.paymentLink?.expireBy)}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Razorpay Hosted Payment Link URL
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shortUrl}
                  className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-mono text-blue-700"
                />
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={!shortUrl}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? "Copied" : "Copy Payment Link"}
                </button>
              </div>
              <p className="text-xs text-slate-500">
                {isTestModeEnvironment()
                  ? "Customer opens the official Razorpay Test Mode payment page (simulated success/failure scenarios available)."
                  : "Customer opens the official Razorpay Live Mode payment page to complete payment."}
              </p>
              <p className={`text-xs ${smsSent ? "text-emerald-700" : "text-slate-500"}`}>
                {smsSent
                  ? `SMS sent to verified phone ${summary.customer?.phone || "on file"}.`
                  : `SMS destination: verified phone ${summary.customer?.phone || "on file"}.`}
              </p>
            </div>

            <div className="grid gap-2 sm:grid-cols-2 pt-1">
              <button
                type="button"
                disabled={!shortUrl || sendingSms}
                onClick={onSendSms}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {sendingSms ? "Sending SMS…" : smsSent ? "Resend Payment Link via SMS" : "Send Payment Link via SMS"}
              </button>
              <a
                href={whatsappUrl || "#"}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  if (!whatsappUrl) e.preventDefault();
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                  whatsappUrl
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : "bg-slate-200 text-slate-400 pointer-events-none"
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Share via WhatsApp
              </a>
            </div>

            <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Back to Assisted Orders
              </button>
              <button
                type="button"
                onClick={onViewOrderDetails}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer"
              >
                View Order Details
              </button>
            </div>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
