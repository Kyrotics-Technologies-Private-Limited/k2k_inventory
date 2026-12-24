import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Order } from "../../types/order";
import {
  buildAssistedPricingPreview,
  buildInitialCustomerProfile,
  buildWhatsAppPaymentUrl,
  calculateDraftSpecialDiscountAmount,
  canDownloadInvoice,
  deriveAssistedLifecycleState,
  deriveAssistedPaymentBadge,
  formatInr,
  formatIstDateTime,
  formatSavedAddressOptionLabel,
  isAssistedFulfillableOrder,
  isAssistedOnlineWorkflowOrder,
  isIntraStateSupplyState,
  pickDefaultSavedAddress,
  resolveAssistedComboUnitPrice,
  resolveAssistedVariantUnitPrice,
} from "../assistedOrder";
import { canManuallySetStatus, orderProgress } from "../orderProgress";
import { AssistedLifecycleBanner, AssistedPaymentSection } from "../../components/admin/assisted/AssistedPaymentSection";
import { OrderCancellationNotice } from "../../components/admin/OrderCancellationNotice";

function makeAssistedOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "ord_1",
    orderNumber: "UV202612099",
    userId: "cust-1",
    customerPhone: "+919876543210",
    orderSource: "admin_assisted",
    orderChannel: "online",
    status: "awaiting payment",
    payment_status: "Pending",
    stockDeductionStatus: "pending",
    total_amount: 1470,
    createdAt: "2026-12-18T07:30:00.000Z",
    paymentLink: {
      intentId: "ast_1",
      providerLinkId: "plink_test1",
      shortUrl: "https://rzp.io/i/test1",
      expireBy: 1797724800,
      state: "created",
      generationStatus: "created",
    },
    ...overrides,
  };
}

describe("Assisted Order UI state & safety helpers", () => {
  it("classifies all 6 assisted payment lifecycle states accurately", () => {
    expect(deriveAssistedLifecycleState(makeAssistedOrder())).toBe("awaiting");
    expect(deriveAssistedPaymentBadge(makeAssistedOrder()).label).toBe("Pending");

    const linkFailed = makeAssistedOrder({
      paymentLink: { intentId: "ast_1", providerLinkId: null, shortUrl: null, state: "pending_generation", generationStatus: "failed" },
    });
    expect(deriveAssistedLifecycleState(linkFailed)).toBe("link_failed");
    expect(deriveAssistedPaymentBadge(linkFailed).label).toBe("Link Failed");

    const expired = makeAssistedOrder({
      paymentLink: { intentId: "ast_1", providerLinkId: "plink_test1", shortUrl: "https://rzp.io/i/test1", state: "expired", generationStatus: "expired" },
    });
    expect(deriveAssistedLifecycleState(expired)).toBe("expired");
    expect(deriveAssistedPaymentBadge(expired).label).toBe("Expired");

    const paid = makeAssistedOrder({
      status: "placed",
      payment_status: "Paid",
      stockDeductionStatus: "deducted",
      razorpay_payment_id: "pay_123",
      paymentLink: { intentId: "ast_1", providerLinkId: "plink_test1", shortUrl: "https://rzp.io/i/test1", state: "paid" },
    });
    expect(deriveAssistedLifecycleState(paid)).toBe("paid");
    expect(deriveAssistedPaymentBadge(paid).label).toBe("Paid");

    const review = makeAssistedOrder({
      status: "payment review",
      payment_status: "Paid",
      stockDeductionStatus: "review",
      razorpay_payment_id: "pay_rev1",
    });
    expect(deriveAssistedLifecycleState(review)).toBe("review");

    const cancelledReconcile = makeAssistedOrder({
      status: "cancelled",
      stockDeductionStatus: "cancelled",
      paymentReconciliation: { required: true, reason: "payment_after_cancellation", paymentId: "pay_late1" },
    });
    expect(deriveAssistedLifecycleState(cancelledReconcile)).toBe("cancelled");
    expect(deriveAssistedPaymentBadge(cancelledReconcile).label).toBe("Reconciliation Required");
  });

  it("blocks fulfillment, progress steps, and invoices until assisted payment is verified & deducted", () => {
    const awaiting = makeAssistedOrder();
    expect(isAssistedFulfillableOrder(awaiting)).toBe(false);
    expect(canManuallySetStatus(awaiting, "placed")).toBe(false);
    expect(canManuallySetStatus(awaiting, "processing")).toBe(false);
    expect(canManuallySetStatus(awaiting, "cancelled")).toBe(true);
    expect(canDownloadInvoice("processing", awaiting)).toBe(false);
    expect(orderProgress(awaiting).percent).toBe(0);
    expect(orderProgress(awaiting).steps.every((s) => !s.reached)).toBe(true);

    const review = makeAssistedOrder({ status: "payment review", payment_status: "Paid", stockDeductionStatus: "review" });
    expect(isAssistedFulfillableOrder(review)).toBe(false);
    expect(canManuallySetStatus(review, "processing")).toBe(false);
    expect(orderProgress(review).steps.every((s) => !s.reached)).toBe(true);

    const paid = makeAssistedOrder({ status: "processing", payment_status: "Paid", stockDeductionStatus: "deducted" });
    expect(isAssistedFulfillableOrder(paid)).toBe(true);
    expect(canManuallySetStatus(paid, "processing")).toBe(true);
    expect(canDownloadInvoice("processing", paid)).toBe(true);
    expect(orderProgress(paid).percent).toBe(25);
  });

  it("formats INR, IST timestamps, WhatsApp share links, and renders assisted banners cleanly", () => {
    expect(formatInr(1470)).toBe("₹1,470.00");
    expect(formatIstDateTime("2026-12-18T07:30:00.000Z")).toContain("IST");

    const wa = buildWhatsAppPaymentUrl({
      phone: "+91 98765 43210",
      orderNumber: "UV202612099",
      shortUrl: "https://rzp.io/i/test1",
      amount: 1470,
    });
    expect(wa).toContain("https://wa.me/919876543210?text=");

    const awaitingHtml = renderToStaticMarkup(
      createElement(AssistedPaymentSection, {
        order: makeAssistedOrder(),
        sendingSms: false,
        checkingStatus: false,
        retryingLink: false,
        onSendSms: () => {},
        onCheckStatus: () => {},
        onRetryOrRegenerateLink: () => {},
      })
    );
    expect(awaitingHtml).toContain("Send Link via SMS");
    expect(awaitingHtml).toContain("Check Payment Status");
    expect(awaitingHtml).toContain("Share via WhatsApp");

    const reviewBanner = renderToStaticMarkup(
      createElement(AssistedLifecycleBanner, {
        order: makeAssistedOrder({ status: "payment review", payment_status: "Paid", stockDeductionStatus: "review", razorpay_payment_id: "pay_rev1" }),
        retryingLink: false,
        cancellingUnpaid: false,
        onRetryOrRegenerateLink: () => {},
        onCancelUnpaidOrder: () => {},
      })
    );
    expect(reviewBanner).toContain("Insufficient Packed Stock (Payment Review)");

    const cancelNotice = renderToStaticMarkup(
      createElement(OrderCancellationNotice, {
        order: { orderSource: "admin_assisted", stockDeductionStatus: "cancelled", restocked: false },
        cancelledDateText: "18 Dec 2026",
      })
    );
    expect(cancelNotice).toContain("Cancelled before payment deduction");
    expect(cancelNotice).not.toContain("Reserved items have been restocked");
  });

  it("auto-fills customer membership info, picks default saved address with landmark, and calculates special discount previews", () => {
    const profile = buildInitialCustomerProfile(
      {
        id: "cust_99",
        name: "Chandan Gupta",
        phone: "+919108456625",
        email: "chandan@kyrotics.com",
        isMember: true,
        membershipType: "UniVillage Gold",
        membershipEndISO: "2099-01-01T00:00:00.000Z",
        discountPercentage: 5,
        uvm: "UVM-0099",
      },
      Date.parse("2026-12-19T00:00:00.000Z")
    );
    expect(profile.profileStatus).toBe("complete");
    expect(profile.membership?.active).toBe(true);
    expect(profile.membership?.membershipType).toBe("UniVillage Gold");
    expect(profile.membership?.discountPercentage).toBe(5);

    const expiredProfile = buildInitialCustomerProfile(
      {
        id: "cust_100",
        name: "Priya",
        phone: "+919900112233",
        isMember: true,
        membershipEndISO: "2020-01-01T00:00:00.000Z",
        discountPercentage: 10,
      },
      Date.parse("2026-12-19T00:00:00.000Z")
    );
    expect(expiredProfile.membership?.active).toBe(false);
    expect(expiredProfile.membership?.discountPercentage).toBe(0);

    const addresses = [
      { id: "a1", name: "Work", phone: "+919108456625", address: "MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001", isDefault: false },
      {
        id: "a2",
        name: "Chandan Gupta",
        phone: "+919108456625",
        appartment: "104, 2nd Floor",
        address: "Indiranagar 100 Feet Road",
        landmark: "Near Metro Station",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560038",
        isDefault: true,
      },
    ];
    const chosen = pickDefaultSavedAddress(addresses);
    expect(chosen?.id).toBe("a2");
    expect(formatSavedAddressOptionLabel(chosen!)).toContain("Home (Default)");
    expect(formatSavedAddressOptionLabel(chosen!)).toContain("Near Metro Station");

    expect(calculateDraftSpecialDiscountAmount("percentage", "10", 2840.5)).toBe(284.05);
    expect(calculateDraftSpecialDiscountAmount("fixed", "149.5", 2840.5)).toBe(149.5);
    expect(calculateDraftSpecialDiscountAmount("percentage", "", 2840.5)).toBe(0);
  });

  it("resolves member prices for members and regular prices for non-members across variants and combos", () => {
    const variant = { price: 480, originalPrice: 495, memberPrice: 445.5 };
    const noMemberFieldVariant = { price: 500, originalPrice: 600, memberPrice: null };
    const combo = { comboPrice: 1290, kpMemberPrice: 1200 };
    const noMemberFieldCombo = { comboPrice: 1000, kpMemberPrice: null };

    expect(resolveAssistedVariantUnitPrice(variant, false, 0)).toBe(480);
    expect(resolveAssistedVariantUnitPrice(variant, true, 5)).toBe(445.5);
    expect(resolveAssistedVariantUnitPrice(noMemberFieldVariant, true, 10)).toBe(540);
    expect(resolveAssistedComboUnitPrice(combo, false, 0)).toBe(1290);
    expect(resolveAssistedComboUnitPrice(combo, true, 5)).toBe(1200);
    expect(resolveAssistedComboUnitPrice(noMemberFieldCombo, true, 10)).toBe(900);
  });

  it("identifies intra-state vs inter-state GST regimes accurately", () => {
    expect(isIntraStateSupplyState("")).toBe(true);
    expect(isIntraStateSupplyState("West Bengal")).toBe(true);
    expect(isIntraStateSupplyState("wb")).toBe(true);
    expect(isIntraStateSupplyState("Karnataka")).toBe(false);
  });

  it("calculates immediate pricing and GST breakdown as soon as items are added", () => {
    expect(buildAssistedPricingPreview([])).toBeNull();

    // Non-member in West Bengal (or default state before address entry)
    const standard = buildAssistedPricingPreview(
      [
        {
          itemType: "product",
          catalogUnitPrice: 220,
          originalPrice: 225,
          memberPrice: 202.5,
          gstPercentage: 5,
          quantity: 1,
        },
      ],
      { membershipActive: false, kpDiscountPercentage: 0, addressState: "" }
    );
    expect(standard).not.toBeNull();
    expect(standard?.membershipDiscountAmount).toBe(0);
    expect(standard?.subtotal).toBe(220);
    expect(standard?.total).toBe(220);
    expect(standard?.taxRegime).toBe("intra_state");
    expect(standard?.totalTaxableAmount).toBe(209.52);
    expect(standard?.totalTaxAmount).toBe(10.48);
    expect(standard?.cgstAmount).toBe(5.24);
    expect(standard?.sgstAmount).toBe(5.24);
    expect(standard?.igstAmount).toBe(0);

    // Active member (10%) with fractional member price & whole-rupee Storefront rounding
    const memberQuote = buildAssistedPricingPreview(
      [
        {
          itemType: "product",
          catalogUnitPrice: 220,
          originalPrice: 225,
          memberPrice: 202.5,
          gstPercentage: 5,
          quantity: 1,
        },
      ],
      { membershipActive: true, kpDiscountPercentage: 10, addressState: "West Bengal" }
    );
    expect(memberQuote?.preSpecialSubtotal).toBe(203);
    expect(memberQuote?.membershipDiscountAmount).toBe(22);
    expect(memberQuote?.total).toBe(203);
    expect(memberQuote?.totalTaxableAmount).toBe(192.86);
    expect(memberQuote?.totalTaxAmount).toBe(9.64);
    expect(memberQuote?.cgstAmount).toBe(4.82);
    expect(memberQuote?.sgstAmount).toBe(4.82);

    // Inter-state supply + applied special discount across mixed GST rates
    const discountedInterstate = buildAssistedPricingPreview(
      [
        {
          itemType: "product",
          catalogUnitPrice: 500,
          originalPrice: 500,
          memberPrice: null,
          gstPercentage: 5,
          quantity: 1,
        },
        {
          itemType: "combo",
          catalogUnitPrice: 1000,
          originalPrice: 1100,
          memberPrice: null,
          gstPercentage: 12,
          quantity: 1,
        },
      ],
      {
        membershipActive: false,
        kpDiscountPercentage: 0,
        addressState: "Karnataka",
        specialDiscount: { type: "percentage", value: 10, reason: "VIP phone order" },
      }
    );
    expect(discountedInterstate?.taxRegime).toBe("inter_state");
    expect(discountedInterstate?.specialDiscountAmount).toBe(150);
    expect(discountedInterstate?.subtotal).toBe(1350);
    expect(discountedInterstate?.total).toBe(1350);
    expect(discountedInterstate?.totalPaise).toBe(135000);
    expect(discountedInterstate?.cgstAmount).toBe(0);
    expect(discountedInterstate?.sgstAmount).toBe(0);
    expect(discountedInterstate?.igstAmount).toBe(discountedInterstate?.totalTaxAmount);
    expect(
      Math.round(
        ((discountedInterstate?.totalTaxableAmount ?? 0) + (discountedInterstate?.totalTaxAmount ?? 0)) * 100
      ) / 100
    ).toBe(1350);
  });

  it("includes only paid and stock-deducted Assisted Orders in the Online Orders fulfillment workflow", () => {
    expect(isAssistedOnlineWorkflowOrder(makeAssistedOrder())).toBe(false);
    expect(
      isAssistedOnlineWorkflowOrder(
        makeAssistedOrder({ status: "cancelled", payment_status: "Pending", stockDeductionStatus: "cancelled" })
      )
    ).toBe(false);
    expect(
      isAssistedOnlineWorkflowOrder(
        makeAssistedOrder({ status: "cancelled", payment_status: "Pending", stockDeductionStatus: "released" })
      )
    ).toBe(false);
    expect(
      isAssistedOnlineWorkflowOrder(
        makeAssistedOrder({ status: "payment review", payment_status: "Paid", stockDeductionStatus: "review" })
      )
    ).toBe(false);
    expect(
      isAssistedOnlineWorkflowOrder(
        makeAssistedOrder({ status: "placed", payment_status: "Paid", stockDeductionStatus: "deducted" })
      )
    ).toBe(true);
    expect(
      isAssistedOnlineWorkflowOrder(
        makeAssistedOrder({ status: "processing", payment_status: "Paid", stockDeductionStatus: "deducted" })
      )
    ).toBe(true);
    expect(
      isAssistedOnlineWorkflowOrder(
        makeAssistedOrder({ status: "delivered", payment_status: "Paid", stockDeductionStatus: "deducted" })
      )
    ).toBe(true);
    // Regular non-assisted orders return false for this helper (they are handled by !isAssistedOrder)
    expect(
      isAssistedOnlineWorkflowOrder({ id: "reg_1", orderSource: "storefront", status: "placed", total_amount: 500 } as Order)
    ).toBe(false);
  });
});

describe("Distributor invoice download", () => {
  it("allows invoice on recorded offline orders independent of payment and retains issued historical invoices", () => {
    const order: Partial<Order> = {orderChannel:"offline",distributorId:"d1",payment_status:"Pending"};
    expect(canDownloadInvoice("placed",order)).toBe(true);
    expect(canDownloadInvoice("cancelled",order)).toBe(false);
    expect(canDownloadInvoice("cancelled",{...order,invoiceStoragePath:"invoices/issued/a.pdf"})).toBe(true);
    expect(canDownloadInvoice("placed",{orderChannel:"online"})).toBe(false);
    expect(canDownloadInvoice("placed",{...order,orderSource:"admin_assisted"})).toBe(false);
  });
});
