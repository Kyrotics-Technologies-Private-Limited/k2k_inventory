# Invoice flow

Inventory issues the PDF when an online or admin-assisted order is marked delivered. Distributor (offline) sales issue their final invoice immediately after the order and stock transaction commits, irrespective of payment or delivery status. Failed uploads can be retried through Download Invoice or the same creation request without creating another sale. It stores the private object at `invoices/issued/{orderId}.pdf` and records `invoiceStoragePath`, `invoiceStorageBucket`, and `invoiceStatus` on `orders/{orderId}`. The create-only upload and transactional invoice number assignment make retries safe. Admin downloads of delivered orders read the stored PDF. Earlier admin downloads remain private previews.

Testing-only exception: in the validated `univillage-testing-a640c` project, Inventory issues eligible online and paid/stock-deducted admin-assisted invoices when Processing commits. Invoice creation is separate from shipment booking, and a failure returns an invoice-pending result without changing the successful shipment. Admin downloads retry the final private PDF through delivery; a subsequent delivery reuses the same stored invoice. Production retains the delivery-based timing and Storefront customer access is unchanged.

Storefront authenticates the customer, verifies order ownership and delivery/payment eligibility, and reads the stored object through Firebase Admin. It never renders or uploads an invoice. Existing `invoiceUrl` values are supported when they refer to an invoice in the configured bucket. Missing or inaccessible objects return a temporary unavailable response.

Both services must use the same Firebase project, Firestore orders collection and Storage bucket. Give Inventory permission to create/read invoice objects and Storefront permission to read them. New PDFs have no public download token. Existing public/token URLs retain their previous access settings.

## Historical GSTR-1 reporting

The Sales Reports page lists all reportable issued invoices from `orders` without a date filter. Its `scope=all` request also includes the full ISO date domain solely for compatibility with older GSTR-1 API versions that require dates; current servers ignore these compatibility bounds for all-history requests. The existing Export Report action asks for a start and end date and fetches that invoice-date range for Excel. No backfill collection, copied invoice rows, or historical invoice regeneration is needed.

To reconcile the existing records and diagnose an empty report, run this read-only audit from `server`:

```powershell
$env:APP_ENV = 'testing'
node scripts/auditGstr1Invoices.js
```

The audit compares the full historical invoice count with the former default date range, counts numbered/delivered orders lacking a saved invoice reference, and summarizes exclusions and reconciliation issues. It does not generate invoices, restore missing metadata, or change invoice numbers, dates, prices, tax, Firestore, or Storage. If a stored invoice is missing essential metadata, verify it against the original PDF before any correction. A reserved number or delivered status alone is not proof of issuance.

For existing testing orders in Processing, Shipped, Out for Delivery or Delivered, use the one-time reconciliation mode (no scheduler):

```powershell
$env:APP_ENV = 'testing'
node scripts/issuePendingInvoices.js --testing-include-processing
```

This is read-only by default and skips previously issued invoice references, ineligible assisted orders and invalid historical GST snapshots. After checking the dry-run results, explicitly apply only in testing using `node scripts/issuePendingInvoices.js --testing-include-processing --apply --confirm-project=univillage-testing-a640c`. This issues previously unissued invoices, not replacements; any existing invoice number/date is retained, and absent dates for new issuance are assigned at issuance. Issued invoices with missing references require manual review rather than regeneration. No production processing-stage issuance is enabled.

## Delivery reconciliation

Carrier events can mark orders delivered through Storefront. Inventory must also issue invoices for these orders and retry failed uploads. Deploy `server/cloudrun.invoice-issuer.job.template.yaml` with the Inventory image, environment and service account, then configure Cloud Scheduler to invoke the job periodically using an authorized service account. The template is a deployment example and is not deployed by the application. Use the matching environment for each project.

To inspect pending invoices locally without writing, run from `server` with `APP_ENV` and the matching Firebase configuration set.

```powershell
node scripts/issuePendingInvoices.js
```

The scheduled job uses `--apply` and can issue invoices for historical delivered orders without a stored reference. Review the dry-run count before enabling it. Existing references are preserved. Invoices become available in Storefront after Inventory has issued them.

## Regenerate historical invoices

`server/scripts/regenerateIssuedInvoices.js` renders with the current Inventory template. It preserves invoice numbers and dates, backs up old PDFs under `invoice-archive/`, verifies uploaded bytes, and updates the order reference in a transaction. A record is written to `invoiceRegenerations`. The default is a read-only dry run. It includes orders with existing invoice references and eligible delivered orders without one.

Run from `server` in PowerShell. Set `APP_ENV` to the intended environment. The example uses testing.

```powershell
$env:APP_ENV = 'testing'
node scripts/regenerateIssuedInvoices.js --dry-run
node scripts/regenerateIssuedInvoices.js --apply --confirm-project=univillage-testing-a640c --order=ORDER_ID
node scripts/regenerateIssuedInvoices.js --apply --confirm-project=univillage-testing-a640c --delete-old
```

The second command replaces one active reference while retaining the old object. The third regenerates all matching orders and deletes recognized, unshared old active objects after backing them up. Unrecognized or shared paths require manual review. Use `--limit=10` to restrict a run. A second run regenerates the matching orders again. Review the dry run and test a single order first. Confirm authorization to replace issued invoices before running against production.
