// Run as a scheduled Inventory job. Dry-run unless --apply is provided.
// Includes deliveries recorded by Storefront/carrier events and retries failed uploads.
if (!process.env.APP_ENV) throw new Error('Set APP_ENV to testing or production.');
const { admin, db, bucket } = require('../firebase/firebase-config');
const { issueInvoice } = require('../services/issuedInvoice');

async function run() {
  const apply = process.argv.includes('--apply');
  const timestamp = () => admin.firestore.FieldValue.serverTimestamp();
  let cursor;
  let pending = 0;
  let failed = 0;
  do {
    let query = db.collection('orders').where('status', 'in', ['Delivered', 'delivered', 'DELIVERED'])
      .orderBy(admin.firestore.FieldPath.documentId()).limit(200);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    for (const doc of page.docs) {
      const order = doc.data();
      if (order.invoiceStoragePath || order.invoiceUrl) continue;
      if (order.orderSource === 'admin_assisted' && (order.stockDeductionStatus !== 'deducted' ||
          String(order.payment_status || '').trim().toLowerCase() !== 'paid')) continue;
      pending++;
      if (!apply) continue;
      try {
        await issueInvoice({ db, bucket, orderId: doc.id, serverTimestamp: timestamp });
        console.log(`Issued invoice for ${doc.id}`);
      } catch (error) {
        failed++;
        console.error(`Invoice issuance failed for ${doc.id}: ${error.message}`);
      }
    }
    cursor = page.docs.at(-1);
    if (page.size < 200) break;
  } while (cursor);
  console.log(`${apply ? 'Processed' : 'Dry run'}: ${pending} pending, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });
