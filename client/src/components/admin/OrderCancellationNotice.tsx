import { XCircle } from "lucide-react";
import type { Order } from "../../types/order";

export function OrderCancellationNotice({
  order,
  cancelledDateText,
}: {
  order: Pick<Order, "cancelledDate" | "warehouseRestockReviewRequired" | "restocked">;
  cancelledDateText?: string;
}) {
  const showRestockedBadge = Boolean(order.restocked && !order.warehouseRestockReviewRequired);
  const message = order.warehouseRestockReviewRequired
    ? "Check the physical stock returned for this pre-cutover order and reconcile it in Stock Management."
    : order.restocked
      ? "Reserved items have been restocked to inventory."
      : "Verify stock in Stock Management.";

  return (
    <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-center justify-between gap-3 shadow-sm">
      <div className="flex items-center gap-3">
        <div className="p-2 bg-red-100 text-red-600 rounded-lg">
          <XCircle className="w-5 h-5" />
        </div>
        <div>
          <p className="text-sm font-semibold text-red-800">This order was cancelled</p>
          <p className="text-xs text-red-600">
            {cancelledDateText && `Cancelled on ${cancelledDateText}. `}
            {message}
          </p>
        </div>
      </div>
      {showRestockedBadge && (
        <span className="px-2.5 py-1 bg-red-100 text-red-700 text-xs font-semibold rounded-md uppercase shrink-0">
          Restocked
        </span>
      )}
    </div>
  );
}
