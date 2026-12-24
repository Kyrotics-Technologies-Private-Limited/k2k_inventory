import type { Order } from "../types/order";

type RefundOrder = Pick<Order, "status" | "payment_status" | "payment_method" |
  "refund_status" | "refunded_amount_paise" | "cancellationRefund">;

export function refundDisplay(order: RefundOrder) {
  const refund = order.cancellationRefund;
  const recorded = String(order.refund_status || "").toLowerCase();
  if (!refund && !["refunded", "partially refunded", "pending", "failed"].includes(recorded)) return null;
  const status = recorded === "refunded" || refund?.status === "processed" ? "processed"
    : recorded === "partially refunded" ? "partial"
    : refund?.status === "needs_review" || recorded === "failed" ? "review"
    : "pending";
  const labels = {
    processed: "Refund processed", partial: "Partially refunded",
    review: "Refund needs review", pending: "Refund pending",
  };
  const amount = status === "partial" || status === "processed"
    ? order.refunded_amount_paise ?? refund?.amountPaise : refund?.amountPaise;
  const currency = refund?.currency || "INR";
  const formattedAmount = typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 && /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(amount / 100) : null;
  return { status, label: labels[status], amount: formattedAmount, refundId: refund?.refundId || null };
}
