/**
 * Regenerates invoice PDFs (including the updated template / authorized signature)
 * for delivered orders (or any order with an existing `invoiceUrl`) in the
 * TESTING Firebase project (`univillage-testing-a640c`).
 *
 * Dry-run by default: validates invoice numbers and renders PDFs in memory without
 * uploading to Firebase Storage or modifying Firestore.
 *
 * Usage (from server/):
 *   node scripts/regenerateTestingInvoices.js                  # dry run (default)
 *   node scripts/regenerateTestingInvoices.js --dry-run        # explicit dry run
 *   node scripts/regenerateTestingInvoices.js --apply          # upload & update Firestore
 *   node scripts/regenerateTestingInvoices.js --order=<id>     # target a single order
 *   node scripts/regenerateTestingInvoices.js --limit=10       # process at most 10 orders
 *   node scripts/regenerateTestingInvoices.js --concurrency=3  # parallel workers (default 3)
 *   node scripts/regenerateTestingInvoices.js --include-all-eligible
 *       # also include processing / shipped / out-for-delivery orders (uploads only when --apply,
 *       # without publishing invoiceUrl on non-delivered orders unless --publish-early is set)
 */

process.env.APP_ENV = 'testing';
require('../env');

const { v4: uuidv4 } = require('uuid');
const {
  db,
  bucket,
  FieldValue,
  validateProjectIsolation,
  REQUIRED_TESTING_ID,
} = require('../firebase/firebase-config');
const { generateInvoicePdf, formatInvoiceNumber } = require('../services/invoicePdf');

const DELIVERED_STATUS = 'delivered';
const ELIGIBLE_STATUSES = new Set([
  'processing',
  'shipped',
  'out for delivery',
  'delivered',
]);

function parseArgs(argv) {
  const apply = argv.includes('--apply');
  const includeAllEligible = argv.includes('--include-all-eligible');
  const publishEarly = argv.includes('--publish-early');
  const orderArg = argv.find((arg) => arg.startsWith('--order='));
  const limitArg = argv.find((arg) => arg.startsWith('--limit='));
  const concurrencyArg = argv.find((arg) => arg.startsWith('--concurrency='));

  const orderId = orderArg ? orderArg.slice('--order='.length).trim() : null;
  const limit = limitArg ? Number.parseInt(limitArg.slice('--limit='.length), 10) : null;
  const concurrency = concurrencyArg
    ? Math.max(1, Number.parseInt(concurrencyArg.slice('--concurrency='.length), 10) || 3)
    : 3;

  if (limitArg && (!Number.isFinite(limit) || limit <= 0)) {
    throw new Error(`Invalid --limit value: ${limitArg}`);
  }

  return { apply, includeAllEligible, publishEarly, orderId, limit, concurrency };
}

function shouldIncludeOrder(data, { includeAllEligible }) {
  const status = String(data?.status || '').trim().toLowerCase();
  const hasInvoiceUrl = Boolean(String(data?.invoiceUrl || '').trim());
  if (status === DELIVERED_STATUS || hasInvoiceUrl) {
    return true;
  }
  return includeAllEligible && ELIGIBLE_STATUSES.has(status);
}

function buildUpdatePayload(order, { invoiceNumber, invoiceUrl, publishUrl }) {
  const update = {};
  if (publishUrl) {
    update.invoiceUrl = invoiceUrl;
  }
  if (!order.invoiceNumber) {
    update.invoiceNumber = invoiceNumber;
  }
  if (!order.invoiceDate) {
    update.invoiceDate = FieldValue.serverTimestamp();
  }
  if (publishUrl) {
    update.invoiceRegeneratedAt = FieldValue.serverTimestamp();
  }
  return update;
}

async function processOrder(doc, options) {
  const order = { id: doc.id, ...doc.data() };
  const status = String(order.status || '').trim().toLowerCase();
  const invoiceNumber =
    order.invoiceNumber ||
    formatInvoiceNumber(order.id, order.created_at || order.createdAt);

  const pdfBuffer = await generateInvoicePdf({ ...order, invoiceNumber });

  if (!options.apply) {
    return {
      id: order.id,
      orderNumber: order.orderNumber || null,
      invoiceNumber,
      bytes: pdfBuffer.length,
      status: 'dry-run-ok',
    };
  }

  if (!bucket) {
    throw new Error('Firebase Storage bucket is not initialized.');
  }

  const fileName = `invoices/${order.id}-${Date.now()}.pdf`;
  const file = bucket.file(fileName);
  const token = uuidv4();

  await file.save(pdfBuffer, {
    contentType: 'application/pdf',
    metadata: {
      metadata: {
        firebaseStorageDownloadTokens: token,
      },
    },
  });

  const invoiceUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(
    fileName
  )}?alt=media&token=${token}`;

  const publishUrl = status === DELIVERED_STATUS || Boolean(order.invoiceUrl) || options.publishEarly;
  const update = buildUpdatePayload(order, { invoiceNumber, invoiceUrl, publishUrl });

  if (Object.keys(update).length > 0) {
    await doc.ref.update(update);
  }

  return {
    id: order.id,
    orderNumber: order.orderNumber || null,
    invoiceNumber,
    bytes: pdfBuffer.length,
    invoiceUrl: publishUrl ? invoiceUrl : '(skipped URL publish for non-delivered order)',
    status: 'regenerated',
  };
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, runWorker);
  await Promise.all(workers);
  return results;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  validateProjectIsolation(process.env.FIREBASE_PROJECT_ID, 'testing');

  if (bucket && bucket.name && !bucket.name.includes(REQUIRED_TESTING_ID)) {
    throw new Error(
      `Refusing to run: storage bucket "${bucket.name}" does not belong to testing project "${REQUIRED_TESTING_ID}".`
    );
  }

  console.log('=== Regenerate Testing Order Invoices ===');
  console.log(`Mode:        ${options.apply ? 'APPLY (writes to Storage + Firestore)' : 'DRY RUN (no writes)'}`);
  console.log(`Project:     ${process.env.FIREBASE_PROJECT_ID}`);
  console.log(`Bucket:      ${bucket ? bucket.name : '(none)'}`);
  console.log(`Concurrency: ${options.concurrency}`);

  let targetDocs = [];
  if (options.orderId) {
    const doc = await db.collection('orders').doc(options.orderId).get();
    if (!doc.exists) {
      throw new Error(`Order "${options.orderId}" not found in testing database.`);
    }
    targetDocs = [doc];
  } else {
    const snapshot = await db.collection('orders').get();
    targetDocs = snapshot.docs.filter((doc) => shouldIncludeOrder(doc.data(), options));
    if (options.limit && targetDocs.length > options.limit) {
      targetDocs = targetDocs.slice(0, options.limit);
    }
  }

  console.log(`Matched orders: ${targetDocs.length}\n`);

  if (targetDocs.length === 0) {
    console.log('No matching orders to process.');
    return;
  }

  let succeeded = 0;
  let failed = 0;

  await runPool(targetDocs, options.concurrency, async (doc, idx) => {
    try {
      const res = await processOrder(doc, options);
      succeeded += 1;
      console.log(
        `[${idx + 1}/${targetDocs.length}] OK   ${res.id} (${res.orderNumber || 'no-orderNo'}) -> ${res.invoiceNumber} (${res.bytes} bytes)`
      );
      return res;
    } catch (err) {
      failed += 1;
      console.error(`[${idx + 1}/${targetDocs.length}] FAIL ${doc.id}: ${err.message}`);
      return { id: doc.id, error: err.message, status: 'failed' };
    }
  });

  console.log('\n=== Summary ===');
  console.log(`Succeeded: ${succeeded}`);
  console.log(`Failed:    ${failed}`);

  if (!options.apply) {
    console.log('\nDry run complete. Re-run with --apply to upload regenerated invoices and update Firestore.');
  }

  if (failed > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('Invoice regeneration failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => db.terminate());
