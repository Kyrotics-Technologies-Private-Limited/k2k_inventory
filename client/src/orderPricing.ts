type PriceLine = {
  quantity?: number;
  unit_price?: number;
  price?: number;
  original_price?: number;
  originalPrice?: number;
  memberPrice?: number;
  member_price?: number;
  effective_unit_price?: number;
  effective_line_value?: number;
};

type PriceSnapshot = {
  items?: PriceLine[];
  shipping_amount?: number;
  shipping_fee?: number;
  kp_discount_percentage?: number;
  total_amount?: number;
};

const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// Use the order snapshot, never the customer's current membership or catalog price.
export function orderPricing(order?: PriceSnapshot | null) {
  const items = order?.items ?? [];
  const shippingFee = Number(order?.shipping_amount ?? order?.shipping_fee ?? 0);
  const pct = Number(order?.kp_discount_percentage ?? 0);
  const quantity = (i: PriceLine) => Number(i.quantity) > 0 ? Number(i.quantity) : 1;
  const member = (i: PriceLine) => Number(i.memberPrice ?? i.member_price ?? 0);
  const candidate = money(items.reduce((sum, i) => sum + member(i) * quantity(i), shippingFee));
  const isMemberOrder = pct > 0 || (items.length > 0 && items.every(i => member(i) > 0)
    && order?.total_amount != null && Math.abs(order.total_amount - candidate) <= 0.5);

  const lines = items.map(i => {
    const qty = quantity(i);
    const base = Number(i.unit_price ?? i.price ?? 0);
    const unitMrp = Number(i.original_price ?? i.originalPrice ?? base);
    const fallback = isMemberOrder
      ? member(i) || unitMrp - unitMrp * pct / 100
      : base;
    const unitSelling = Number(i.effective_unit_price ?? fallback);
    const hasEffectiveLine =
      typeof i.effective_line_value === "number" &&
      Number.isFinite(i.effective_line_value) &&
      i.effective_line_value >= 0;
    const itemTotal = hasEffectiveLine ? money(i.effective_line_value!) : money(unitSelling * qty);
    const itemOrigPrice = Math.max(money(unitMrp * qty), itemTotal);
    return { qty, unitMrp, unitSelling, itemTotal, itemOrigPrice, itemSavings: money(itemOrigPrice - itemTotal) };
  });
  const totalUnits = lines.reduce((sum, line) => sum + line.qty, 0);
  const mrpTotal = money(lines.reduce((sum, line) => sum + line.itemOrigPrice, 0));
  const subtotal = money(lines.reduce((sum, line) => sum + line.itemTotal, 0));
  const finalTotal = Number(order?.total_amount ?? money(subtotal + shippingFee));
  const adjustment = money(finalTotal - subtotal - shippingFee);
  return { lines, totalUnits, mrpTotal, subtotal, isMemberOrder, shippingFee, finalTotal,
    savings: money(mrpTotal - subtotal), adjustment,
    adjustmentLabel: Math.abs(adjustment) <= 0.5 ? "Round Off" : "Order Adjustment" };
}

export const rupees = (n: number) => "₹" + n.toLocaleString("en-IN", {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
