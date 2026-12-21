import { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  Send,
} from "lucide-react";
import type { Order } from "../../../types/order";
import {
  buildWhatsAppPaymentUrl,
  deriveAssistedLifecycleState,
  deriveAssistedPaymentBadge,
  formatInr,
  formatIstDateTime,
  hasActivePaymentLink,
  isTestModeEnvironment,
} from "../../../utils/assistedOrder";

interface BannerProps {
  order: Order;
  retryingLink: boolean;
  cancellingUnpaid: boolean;
  onRetryOrRegenerateLink: (regenerateIfTerminal: boolean) => void;
  onCancelUnpaidOrder: () => void;
}

export function AssistedLifecycleBanner({
  order,
  retryingLink,
  cancellingUnpaid,
  onRetryOrRegenerateLink,
  onCancelUnpaidOrder,
}: BannerProps) {
  const state = deriveAssistedLifecycleState(order);

  if (state === "cancelled" && order.paymentReconciliation?.required) {
    return (
      <div className="rounded-xl border border-rose-300 bg-rose-50 p-4 flex items-start gap-3 shadow-sm">
        <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
        <div className="text-xs sm:text-sm text-rose-900">
          <strong className="font-semibold">Reconciliation Required — Payment After Cancellation:</strong> Verified payment{" "}
          <span className="font-mono font-semibold">{order.paymentReconciliation.paymentId || "captured"}</span> arrived after cancellation. Order remains Cancelled without deducting or restoring stock.
        </div>
      </div>
    );
  }

  if (state === "review") {
    return (
      <div className="rounded-xl border border-rose-300 bg-rose-50 p-4 flex items-start gap-3 shadow-sm">
        <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
        <div className="space-y-1 text-xs sm:text-sm text-rose-900">
          <div className="font-semibold">
            Payment Received — Insufficient Packed Stock (Payment Review)
          </div>
          <p className="text-xs text-rose-800">
            Verified payment{" "}
            <span className="font-mono font-semibold">{order.razorpay_payment_id || order.payment_id || "captured"}</span>{" "}
            is preserved as Paid, but warehouse packed stock could not satisfy the frozen demand. Fulfillment, Shadowfax booking, and invoice generation remain blocked until reconciled.
          </p>
        </div>
      </div>
    );
  }

  if (state === "paid") {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm text-emerald-900">
            <strong className="font-semibold">Payment Verified &amp; Packed Stock Deducted:</strong> Order follows the standard fulfillment workflow (<em>Placed → Processing → Shipped → Out for Delivery → Delivered</em>) with Shadowfax &amp; GST invoice support.
          </div>
        </div>
        <span className="rounded-full border border-emerald-300 bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 shrink-0">
          Fulfillment Unlocked
        </span>
      </div>
    );
  }

  if (state === "link_failed") {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div className="text-xs sm:text-sm text-rose-900">
          <strong className="font-semibold">Payment Link Generation Failed:</strong>{" "}
          {order.paymentLink?.lastError || "Gateway request did not complete."} Retry safely to recover or generate one link without duplicating this order.
        </div>
        <button
          type="button"
          disabled={retryingLink}
          onClick={() => onRetryOrRegenerateLink(false)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${retryingLink ? "animate-spin" : ""}`} />
          {retryingLink ? "Retrying…" : "Retry Link Generation"}
        </button>
      </div>
    );
  }

  if (state === "expired") {
    return (
      <div className="rounded-xl border border-orange-200 bg-orange-50 p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div className="text-xs sm:text-sm text-orange-950">
          <strong className="font-semibold">Payment Link Expired:</strong> The previous payment link is no longer payable and zero stock was deducted. Regenerate a new link on this same order.
        </div>
        <button
          type="button"
          disabled={retryingLink}
          onClick={() => onRetryOrRegenerateLink(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${retryingLink ? "animate-spin" : ""}`} />
          {retryingLink ? "Regenerating…" : "Regenerate Payment Link"}
        </button>
      </div>
    );
  }

  if (state === "awaiting") {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div className="text-xs sm:text-sm text-amber-900">
          <strong className="font-semibold">Awaiting Customer Payment:</strong> Fulfillment, Shadowfax booking, and GST invoice are locked until Razorpay confirms payment capture and packed stock is deducted.
        </div>
        <button
          type="button"
          disabled={cancellingUnpaid}
          onClick={onCancelUnpaidOrder}
          className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
        >
          {cancellingUnpaid ? "Cancelling…" : "Cancel Unpaid Order"}
        </button>
      </div>
    );
  }

  return null;
}

interface PaymentSectionProps {
  order: Order;
  sendingSms: boolean;
  checkingStatus: boolean;
  retryingLink: boolean;
  onSendSms: () => void;
  onCheckStatus: () => void;
  onRetryOrRegenerateLink: (regenerateIfTerminal: boolean) => void;
}

export function AssistedPaymentSection({
  order,
  sendingSms,
  checkingStatus,
  retryingLink,
  onSendSms,
  onCheckStatus,
  onRetryOrRegenerateLink,
}: PaymentSectionProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const testMode = isTestModeEnvironment();
  const state = deriveAssistedLifecycleState(order);
  const payBadge = deriveAssistedPaymentBadge(order);
  const shortUrl = order.paymentLink?.shortUrl || "";
  const activeLink = hasActivePaymentLink(order);
  const phone = order.customerPhone || order.address?.phone || null;
  const whatsappUrl = buildWhatsAppPaymentUrl({
    phone,
    orderNumber: order.orderNumber || order.id,
    shortUrl,
    amount: order.total_amount,
  });
  const paymentRef = order.razorpay_payment_id || order.payment_id || null;

  const copyText = (value: string, key: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 2000);
  };

  return (
    <div className="pt-4 border-t border-gray-100 space-y-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-bold text-gray-900 text-sm flex items-center gap-2">
          <CreditCard className="w-4 h-4 text-gray-500" />
          <span>Payment Information</span>
        </h4>
        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ring-1 ${payBadge.badgeClass}`}>
          {payBadge.label}
        </span>
      </div>

      <div className="bg-gray-50 rounded-xl p-3.5 space-y-2 border border-gray-100 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-500">Method</span>
          <span className="font-semibold text-gray-900">
            Razorpay Payment Link {testMode ? "(Test Mode)" : "(Live Mode)"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-500">Customer Phone</span>
          <span className="font-mono font-medium text-gray-800">{phone || "Unavailable"}</span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-500">Stock Deduction</span>
          <span className="font-semibold text-gray-800 capitalize">
            {order.stockDeductionStatus || "pending"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-gray-200/70">
          <span className="text-gray-500 shrink-0">Payment Link</span>
          {shortUrl ? (
            <div className="flex items-center gap-1.5 min-w-0">
              <a
                href={shortUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-blue-600 truncate hover:underline inline-flex items-center gap-1"
              >
                <span className="truncate">{shortUrl}</span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </a>
              <button
                type="button"
                onClick={() => copyText(shortUrl, "link")}
                className="px-1.5 py-0.5 rounded border border-gray-300 bg-white text-gray-700 hover:bg-gray-100 cursor-pointer shrink-0 inline-flex items-center gap-1"
              >
                {copiedKey === "link" ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                {copiedKey === "link" ? "Copied" : "Copy"}
              </button>
            </div>
          ) : (
            <span className="text-gray-400">Not generated yet</span>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-500">Link Expiration</span>
          <span className="text-gray-800">{formatIstDateTime(order.paymentLink?.expireBy)}</span>
        </div>

        {order.paymentLink?.lastSmsSentAt && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-500">Last SMS Sent</span>
            <span className="text-gray-800">{formatIstDateTime(order.paymentLink.lastSmsSentAt)}</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-gray-200/70">
          <span className="text-gray-500">Payment Reference</span>
          {paymentRef ? (
            <div className="flex items-center gap-1.5">
              <span className="font-mono font-semibold text-gray-900">{paymentRef}</span>
              <button
                type="button"
                onClick={() => copyText(paymentRef, "pay-ref")}
                className="text-gray-400 hover:text-gray-600 cursor-pointer"
                title="Copy Payment Reference"
              >
                {copiedKey === "pay-ref" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          ) : (
            <span className="text-gray-400">—</span>
          )}
        </div>

        {order.paymentCompletedAt && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-500">Completed On</span>
            <span className="font-medium text-gray-800">{formatIstDateTime(order.paymentCompletedAt)}</span>
          </div>
        )}

        {order.paymentReconciliation?.required && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-rose-800 space-y-0.5">
            <div className="font-semibold">
              Incident: {order.paymentReconciliation.reason || "manual_reconciliation"}
            </div>
            {order.paymentReconciliation.paymentId && (
              <div className="font-mono">
                Ref: {order.paymentReconciliation.paymentId} ({formatInr((order.paymentReconciliation.amountPaise ?? 0) / 100)})
              </div>
            )}
          </div>
        )}
      </div>

      {/* Contextual Actions */}
      <div className="grid gap-2 sm:grid-cols-2">
        {state === "awaiting" && (
          <>
            <button
              type="button"
              disabled={!activeLink || sendingSms}
              onClick={onSendSms}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {sendingSms
                ? "Sending SMS…"
                : order.paymentLink?.lastSmsSentAt
                ? "Resend Link via SMS"
                : "Send Link via SMS"}
            </button>
            <button
              type="button"
              disabled={checkingStatus}
              onClick={onCheckStatus}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
              {checkingStatus ? "Checking…" : "Check Payment Status"}
            </button>
            {shortUrl && (
              <button
                type="button"
                onClick={() => copyText(shortUrl, "btn-link")}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-100 cursor-pointer"
              >
                {copiedKey === "btn-link" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === "btn-link" ? "Link Copied" : "Copy Link"}
              </button>
            )}
            {whatsappUrl && (
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Share via WhatsApp
              </a>
            )}
          </>
        )}

        {state === "link_failed" && (
          <>
            <button
              type="button"
              disabled={retryingLink}
              onClick={() => onRetryOrRegenerateLink(false)}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${retryingLink ? "animate-spin" : ""}`} />
              {retryingLink ? "Retrying…" : "Retry / Recover Link"}
            </button>
            <button
              type="button"
              disabled={checkingStatus}
              onClick={onCheckStatus}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
              Check Payment Status
            </button>
          </>
        )}

        {state === "expired" && (
          <>
            <button
              type="button"
              disabled={retryingLink}
              onClick={() => onRetryOrRegenerateLink(true)}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${retryingLink ? "animate-spin" : ""}`} />
              {retryingLink ? "Regenerating…" : "Regenerate Link"}
            </button>
            <button
              type="button"
              disabled={checkingStatus}
              onClick={onCheckStatus}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
              Check Payment Status
            </button>
          </>
        )}

        {(state === "paid" || state === "review") && (
          <button
            type="button"
            disabled={checkingStatus}
            onClick={onCheckStatus}
            className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
            {checkingStatus ? "Refreshing…" : "Check Payment Status"}
          </button>
        )}
      </div>
    </div>
  );
}
