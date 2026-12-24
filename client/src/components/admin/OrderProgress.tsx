import { ShoppingCart, Package, Truck, MapPin, CheckCircle2 } from "lucide-react";
import type { Order } from "../../types/order";
import { orderProgress } from "../../utils/orderProgress";
import { isDistributorOrder } from "../../utils/assistedOrder";
import { shipmentView } from "../../utils/shipment";

const icons = [ShoppingCart, Package, Truck, MapPin, CheckCircle2];

export function OrderProgress({ order }: { order: Order }) {
  if (isDistributorOrder(order)) return null;
  const progress = orderProgress(order);
  const delivery = shipmentView(order);
  return (
    <section aria-label="Order progress" className="bg-white rounded-2xl border border-gray-200 p-3 sm:p-6 shadow-sm">
      {delivery.deliveryValue && (
        <div className="mb-4 flex items-center gap-2 sm:mb-6" aria-label={delivery.expectedLabel || "Delivery date"}>
          <Truck className="size-5 shrink-0 text-emerald-700" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs text-gray-500">{delivery.expectedLabel}</p>
            <p className={`text-sm font-semibold break-words ${delivery.expectedPending ? "text-gray-600" : "text-emerald-700"}`}>
              {delivery.deliveryValue}
            </p>
          </div>
        </div>
      )}
      <div className="relative">
        <div className="absolute top-6 inset-x-[10%] -translate-y-1/2 hidden sm:block"
          role="progressbar" aria-label="Order progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
          <div className="h-0.5 bg-gray-200 w-full">
            <div className="h-0.5 bg-blue-600 transition-all duration-500" style={{ width: `${progress.percent}%` }} />
          </div>
        </div>
        <ol className="grid grid-cols-5 gap-1 sm:gap-2 text-center relative z-10">
          {progress.steps.map((step, index) => {
            const Icon = icons[index];
            return (
              <li key={step.label} className="flex min-w-0 flex-col items-center" data-reached={step.reached}>
                <div className={`size-9 sm:size-12 rounded-full flex items-center justify-center border-2 transition-all ${
                  step.reached
                    ? index === 4 ? "bg-emerald-50 border-emerald-600 text-emerald-600 shadow-sm"
                      : "bg-blue-50 border-blue-600 text-blue-600 shadow-sm"
                    : "bg-gray-50 border-gray-300 text-gray-400"
                }`}>
                  <Icon className="size-4 sm:size-5" aria-hidden />
                </div>
                <h4 className="mt-2 sm:mt-3 text-[10px] sm:text-sm font-semibold text-gray-900 break-words">{step.label}</h4>
                <p className="text-[10px] leading-3 sm:text-xs text-gray-500 mt-0.5 break-words [overflow-wrap:anywhere]">{step.timestamp}</p>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
