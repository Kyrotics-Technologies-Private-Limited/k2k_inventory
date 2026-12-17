import { expect, it } from "vitest";
import { orderPricing, rupees } from "./orderPricing";

const oil = { original_price: 375, unit_price: 367, memberPrice: 337.5, quantity: 1 };

it("keeps the member discount distinct from the payment round-off", () => {
  const result = orderPricing({ items: [{ ...oil, effective_unit_price: 337.5 }],
    kp_discount_percentage: 10, total_amount: 338 });
  expect(result).toMatchObject({ mrpTotal: 375, savings: 37.5, subtotal: 337.5,
    adjustment: 0.5, finalTotal: 338, adjustmentLabel: "Round Off" });
  expect(rupees(result.lines[0].unitSelling)).toBe("₹337.50");
});

it("uses the regular selling price when member pricing was not applied", () => {
  expect(orderPricing({ items: [oil], total_amount: 367 })).toMatchObject({
    isMemberOrder: false, subtotal: 367, savings: 8, adjustment: 0,
  });
});

it("counts quantity and shipping once and rounds only the final payment", () => {
  const result = orderPricing({ items: [{ ...oil, quantity: 2 }, { unit_price: 101, memberPrice: 90.25 }],
    shipping_amount: 40, total_amount: 805, kp_discount_percentage: 10 });
  expect(result).toMatchObject({ totalUnits: 3, subtotal: 765.25, adjustment: -0.25, finalTotal: 805 });
});

it("recognizes historical member orders when prices reconcile with the payment", () => {
  expect(orderPricing({ items: [oil], total_amount: 338 }).savings).toBe(37.5);
});
