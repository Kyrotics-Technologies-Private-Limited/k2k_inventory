import { refundDisplay } from "../../utils/refundStatus";
import type { Order } from "../../types/order";

export function OrderRefundNotice({ order }: { order: Order }) {
  const refund = refundDisplay(order);
  if (!refund) {
    if (order.status !== "cancelled" || String(order.payment_status || "").toLowerCase() !== "paid") return null;
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="status">
        <p className="font-semibold">Refund status unavailable</p>
        <p className="mt-1 text-xs">Verify the payment and refund record before taking action.</p>
      </div>
    );
  }
  const tone = refund.status === "processed" ? "border-green-200 bg-green-50 text-green-800"
    : refund.status === "review" ? "border-red-200 bg-red-50 text-red-800"
    : "border-amber-200 bg-amber-50 text-amber-900";
  return (
    <section className={`rounded-xl border p-4 text-sm ${tone}`} aria-label="Refund details">
      <p className="font-semibold">{refund.label}</p>
      <dl className="mt-2 space-y-1 text-xs">
        {refund.amount && <div className="flex gap-2"><dt>Refund amount</dt><dd className="font-semibold">{refund.amount}</dd></div>}
        {refund.refundId && <div className="flex gap-2"><dt>Razorpay refund ID</dt><dd className="break-all font-mono">{refund.refundId}</dd></div>}
      </dl>
      {refund.status === "review" && <p className="mt-2 text-xs">Check the Razorpay payment and refund records before retrying.</p>}
    </section>
  );
}
