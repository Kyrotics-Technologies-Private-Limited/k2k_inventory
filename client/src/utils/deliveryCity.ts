import type { Order } from "../types/order";

export function deliveryCityFor(order: Pick<Order, "address" | "deliveryCitySuggestion">) {
  const saved = order.address?.city?.trim();
  if (saved) return saved;
  const suggestion = order.deliveryCitySuggestion;
  return suggestion && suggestion.pincode === String(order.address?.pincode)
    ? suggestion.city.trim() : "";
}
