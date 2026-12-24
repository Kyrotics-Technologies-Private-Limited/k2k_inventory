import { describe, expect, it } from "vitest";
import { refundDisplay } from "../refundStatus";

describe("refundDisplay", () => {
  it("does not infer a refund from cancellation alone", () => {
    expect(refundDisplay({ status: "cancelled", payment_status: "Paid" })).toBeNull();
  });
  it("shows pending amount and reference", () => {
    expect(refundDisplay({ status: "cancelled", cancellationRefund: {
      status: "submitted", amountPaise: 20250, currency: "INR", refundId: "rfnd_123",
    } })).toMatchObject({ status: "pending", amount: "₹202.50", refundId: "rfnd_123" });
  });
  it("recognizes the processed ledger and review states", () => {
    const order = { status: "cancelled" as const, cancellationRefund: {
      status: "needs_review" as const, amountPaise: 100, currency: "INR",
    } };
    expect(refundDisplay(order)?.status).toBe("review");
    expect(refundDisplay({ ...order, refund_status: "Refunded", refunded_amount_paise: 100 })?.status).toBe("processed");
  });
});
