# Invoice flow

Inventory issues the PDF when an order is marked delivered. It stores the private object at `invoices/issued/{orderId}.pdf` and records `invoiceStoragePath`, `invoiceStorageBucket`, and `invoiceStatus` on `orders/{orderId}`. The create-only upload and transactional invoice number assignment make retries safe. Admin downloads of delivered orders read the stored PDF. Earlier admin downloads remain private previews.

Storefront authenticates the customer, verifies order ownership and delivery/payment eligibility, and reads the stored object through Firebase Admin. It never renders or uploads an invoice. Existing `invoiceUrl` values are supported when they refer to an invoice in the configured bucket. Missing or inaccessible objects return a temporary unavailable response.

Both services must use the same Firebase project, Firestore orders collection and Storage bucket. Give Inventory permission to create/read invoice objects and Storefront permission to read them. New PDFs have no public download token. Existing public/token URLs retain their previous access settings.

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
