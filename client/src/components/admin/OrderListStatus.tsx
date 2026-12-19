import { useState } from "react";
import { FiChevronDown, FiLock } from "react-icons/fi";
import type { Order } from "../../types/order";
import { deliveryCityFor } from "../../utils/deliveryCity";
import { canManuallySetStatus, isShadowfaxManaged } from "../../utils/orderProgress";
import { awbOf } from "../../utils/shipment";

const colors: Record<Order["status"], string> = {
  "awaiting payment": "bg-amber-100 text-amber-800",
  "payment review": "bg-rose-100 text-rose-800",
  placed: "bg-gray-100 text-gray-800",
  processing: "bg-purple-100 text-purple-800",
  shipped: "bg-indigo-100 text-indigo-800",
  "out for delivery": "bg-sky-100 text-sky-800",
  delivered: "bg-green-100 text-green-800",
  cancelled: "bg-red-100 text-red-800",
  returned: "bg-yellow-100 text-yellow-800",
  returning: "bg-amber-100 text-amber-800",
  "return requested": "bg-amber-100 text-amber-800",
  lost: "bg-red-100 text-red-800",
};

export function statusLabel(status: Order["status"]): string {
  return status === "placed" ? "Placed" : status.replace(/\b\w/g, letter => letter.toUpperCase());
}

export function canStartProcessing(order: Order): boolean {
  return ["placed", "processing"].includes(order.status) &&
    !awbOf(order) &&
    !["pending", "review", "booked"].includes(order.shipmentBooking?.state || "") &&
    canManuallySetStatus(order, "processing");
}

export function OrderListStatus({ order, disabled, saving, onProcess }: {
  order: Order;
  disabled: boolean;
  saving: boolean;
  onProcess: (orderId: string, city: string) => void;
}) {
  const [city, setCity] = useState(() => deliveryCityFor(order));
  const label = statusLabel(order.status);
  const orderNumber = order.orderNumber || order.id;
  const color = colors[order.status] || colors.placed;
  if (!canStartProcessing(order)) {
    const managed = isShadowfaxManaged(order);
    return (
      <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-semibold ${color}`}
        title={managed ? "Updated automatically by Shadowfax" : "No manual processing transition available"}>
        {label}{managed && <FiLock aria-label="Managed by Shadowfax" className="size-3" />}
      </span>
    );
  }

  const savedCity = order.address?.city?.trim();
  const selectedCity = savedCity || city.trim();
  return (
    <div className="flex flex-col items-start gap-1.5">
      <div className="relative inline-flex items-center">
        <select
          aria-label={`Status for order ${orderNumber}`}
          value="current"
          disabled={disabled}
          onChange={event => {
            if (event.target.value === "processing" && selectedCity) onProcess(order.id, selectedCity);
          }}
          className={`appearance-none rounded-lg py-1.5 pl-2.5 pr-7 text-xs font-semibold cursor-pointer focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60 ${color}`}
        >
          <option value="current">{saving ? "Booking..." : label}</option>
          <option value="processing" disabled={!selectedCity}>
            {order.status === "processing" ? "Retry booking" : "Processing"}
          </option>
        </select>
        <FiChevronDown aria-hidden className="pointer-events-none absolute right-2 size-3" />
      </div>
      {!savedCity && (
        <input
          aria-label={`Delivery city for order ${orderNumber}`}
          placeholder="Delivery city"
          value={city}
          maxLength={50}
          disabled={disabled}
          onChange={event => setCity(event.target.value)}
          className="w-32 rounded border border-gray-300 bg-white px-2 py-1 text-xs"
        />
      )}
    </div>
  );
}
