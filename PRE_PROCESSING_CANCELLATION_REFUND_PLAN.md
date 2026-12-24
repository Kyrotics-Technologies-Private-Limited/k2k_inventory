# Pre-processing cancellation and refund plan

## Scope

Allow a customer to cancel their own order while its authoritative status is `placed`. For captured Razorpay payments, initiate a full refund to the original payment method. Keep Shadowfax delivery failures, RTO, customer returns, assisted orders and offline refunds outside this phase.

## Current state

- Inventory `PUT /orders/:orderId/cancel` in `server/controllers/orderController.js` currently allows `placed` and `processing` for some orders, blocks orders with payment identifiers or a paid status, and restores stock transactionally.
- The inventory client discards the cancellation response. This is not the customer Storefront UI.
- Checkout and payment authority belong to Storefront. Inventory delegates shipment operations to Storefront through `server/services/processingShipment.js`. The Storefront source is not in this workspace, so confirm its cancellation endpoint, payment schema and webhook implementation before implementing there.
- Existing inventory safeguards for assisted orders and carrier-managed orders must remain intact.

## Implementation

1. **Confirm ownership and contract.** Inspect the Storefront cancellation and Razorpay integration. Use Storefront as the single refund initiator for storefront orders. Define a cancellation response containing order status, refund status, amount, currency and a safe reference. Restrict this customer action to `placed`; reject processing or shipment-booked orders. Authenticate the customer and verify ownership server-side.
2. **Make cancellation atomic.** In a database transaction, recheck eligibility and race against the transition to processing. Mark the order cancelled, record the reason and timestamp, and create a durable refund work item if money was captured. Prevent processing or shipment booking once cancelled. Do not call Razorpay inside a retried database transaction. Repeated cancellation requests return the existing result.
3. **Resolve payment state.** Verify the payment ID, order association, currency and captured amount from trusted records and Razorpay as needed. Refund the remaining captured amount after existing refunds, including paid shipping and tax. For unpaid/COD orders, do not create a refund. Handle authorized or in-flight payments explicitly through the provider-supported cancellation/capture policy and reconcile late captures. Missing or inconsistent payment data goes to review.
4. **Process refunds.** A durable worker calls the Razorpay refund API using a stable idempotency key and identical request body on retries. Persist the provider refund ID, amount, attempts and status. After a timeout, reconcile the existing refund before retrying; never issue a fresh refund blindly. Retry transient failures with backoff and flag permanent failures for support.
5. **Reconcile status.** Verify Razorpay webhook signatures against the raw body, deduplicate events and validate payment/refund association. Handle `refund.processed` and `refund.failed` without regressing terminal states on out-of-order events. Poll unresolved refunds periodically. Track refund status independently of order status, for example `pending`, `processed`, `failed`, `needs_review`.
6. **Synchronize inventory.** Reuse the existing stock restoration transaction and idempotency safeguards where the inventory service owns the stock ledger. Identify which service owns reservations versus deductions and ensure exactly one release or restock. Preserve review flags for historical orders. Align or restrict the inventory cancellation endpoint so it cannot bypass the Storefront refund workflow.
7. **Update customer and admin views.** Show Cancel only for eligible placed orders. Display cancellation confirmation and refund amount/status, including pending or failed cases. Show the provider reference and a support review action to authorized admins. Never claim funds have reached the bank merely because cancellation succeeded.
8. **Test and roll out.** Use Razorpay test mode and mocked failures. Add a reconciliation dashboard or alerts for stuck work. Roll out behind a feature flag and monitor cancellation/refund mismatches before enabling broadly.

## Acceptance tests

- Paid placed order cancels and receives one full refund; stock is restored once.
- Unpaid/COD order cancels without a Razorpay refund.
- Another customer's order, processing order and active shipment cannot be cancelled through this path.
- Concurrent cancel and processing requests produce one valid outcome.
- Duplicate requests, worker retries, webhook duplicates and timeouts cannot double-refund or double-restock.
- Late capture, pre-existing partial refund, insufficient balance, failed refund and webhook loss are reconciled or flagged for review.
- Customer and admin views reflect pending, processed and failed refunds accurately.

## References

- [Razorpay refund guidance](https://razorpay.com/terms/)
- [Razorpay webhooks](https://razorpay.com/docs/webhooks)
- [Refund webhook events](https://axisbank-docs.razorpay.com/payments/refunds/subscribe-to-webhooks)
- [Razorpay refund idempotency guidance](https://razorpay.com/blog/payment-gateway-webhooks-india/)
