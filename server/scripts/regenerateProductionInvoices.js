/**
 * Removes old invoice PDFs from the PRODUCTION Firebase Storage bucket and
 * regenerates all invoices in the new format for delivered orders (or any order
 * with an existing `invoiceUrl` / `invoiceStoragePath`) in the PRODUCTION
 * Firebase project (`univillage-503009`).
 *
 * Dry-run by default: validates invoice numbers, counts old storage objects, and
 * renders PDFs in memory without deleting from Storage, uploading, or modifying Firestore.
 *
 * Usage (from server/):
 *   node scripts/regenerateProductionInvoices.js                  # dry run (default)
 *   node scripts/regenerateProductionInvoices.js --dry-run        # explicit dry run
 *   node scripts/regenerateProductionInvoices.js --apply          # delete old + upload new + update Firestore
 *   node scripts/regenerateProductionInvoices.js --order=<id>     # target a single order (deletes only its old file)
 *   node scripts/regenerateProductionInvoices.js --limit=10       # process at most 10 orders (deletes only their old files)
 *   node scripts/regenerateProductionInvoices.js --concurrency=3  # parallel workers (default 3)
 *   node scripts/regenerateProductionInvoices.js --skip-delete    # regenerate without deleting old storage files
 *   node scripts/regenerateProductionInvoices.js --include-all-eligible
 *       # also include processing / shipped / out-for-delivery orders (uploads only when --apply,
 *       # without publishing invoiceStoragePath on non-delivered orders unless --publish-early is set)
 */

process.env.APP_ENV = 'production';
const { EXPECTED_PROJECT_IDS } = require('../env');

const {
  db,
  bucket,
  FieldValue,
  validateProjectIsolation,
} = require('../firebase/firebase-config');
const { generateInvoicePdf, formatInvoiceNumber } = require('../services/invoicePdf');
const { ensureOrderInvoiceNumber } = require('../services/invoiceNumber');

const REQUIRED_PRODUCTION_ID = EXPECTED_PROJECT_IDS.production;
const INVOICE_STORAGE_PREFIX = 'invoices/';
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
  const skipDelete = argv.includes('--skip-delete');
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

  return { apply, includeAllEligible, publishEarly, skipDelete, orderId, limit, concurrency };
}

function shouldIncludeOrder(data, { includeAllEligible }) {
  const status = String(data?.status || '').trim().toLowerCase();
  const hasInvoice = Boolean(
    String(data?.invoiceStoragePath || '').trim() ||
    String(data?.invoiceUrl || '').trim()
  );
  if (status === DELIVERED_STATUS || hasInvoice) {
    return true;
  }
  return includeAllEligible && ELIGIBLE_STATUSES.has(status);
}

function buildUpdatePayload(order, { invoiceNumber, fileName, bucketName, publishUrl }) {
  const update = {};
  if (publishUrl) {
    update.invoiceStoragePath = fileName;
    update.invoiceStorageBucket = bucketName;
    update.invoiceStatus = 'issued';
    update.invoiceUrl = FieldValue.delete();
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

async function deleteStaleInvoices({ apply, concurrency, keepPaths }) {
  const [files] = await bucket.getFiles({ prefix: INVOICE_STORAGE_PREFIX });
  const staleFiles = files.filter((file) => !keepPaths.has(file.name));
  console.log(
    `Storage files under "${INVOICE_STORAGE_PREFIX}": ${files.length} total, ${staleFiles.length} old/stale`
  );

  if (!apply || staleFiles.length === 0) {
    return { deleted: 0, found: staleFiles.length, failed: 0 };
  }

  let deleted = 0;
  let failed = 0;

  await runPool(staleFiles, concurrency, async (file, idx) => {
    try {
      await file.delete({ ignoreNotFound: true });
      deleted += 1;
      if ((idx + 1) % 25 === 0 || idx + 1 === staleFiles.length) {
        console.log(`Deleted ${idx + 1}/${staleFiles.length} old storage files...`);
      }
    } catch (err) {
      failed += 1;
      console.error(`Failed to delete "${file.name}": ${err.message}`);
    }
  });

  return { deleted, found: staleFiles.length, failed };
}

async function deleteOrderOldStorageFile(order, newFileName) {
  const oldPath = String(order?.invoiceStoragePath || '').trim();
  if (!oldPath || oldPath === newFileName || !oldPath.startsWith(INVOICE_STORAGE_PREFIX)) {
    return false;
  }
  await bucket.file(oldPath).delete({ ignoreNotFound: true });
  return true;
}

async function processOrder(doc, options, { deletePerOrder }) {
  const rawOrder = { id: doc.id, ...doc.data() };
  const status = String(rawOrder.status || '').trim().toLowerCase();

  if (!options.apply) {
    const invoiceNumber =
      rawOrder.invoiceNumber ||
      formatInvoiceNumber(rawOrder.id, rawOrder.created_at || rawOrder.createdAt);
    const pdfBuffer = await generateInvoicePdf({ ...rawOrder, invoiceNumber });
    return {
      id: rawOrder.id,
      orderNumber: rawOrder.orderNumber || null,
      invoiceNumber,
      bytes: pdfBuffer.length,
      status: 'dry-run-ok',
    };
  }

  if (!bucket) {
    throw new Error('Firebase Storage bucket is not initialized.');
  }

  const ensured = await ensureOrderInvoiceNumber(db, rawOrder.id, {
    serverTimestamp: () => FieldValue.serverTimestamp(),
  });
  const order = ensured.orderData;
  const invoiceNumber = ensured.invoiceNumber;
  const pdfBuffer = await generateInvoicePdf({ ...order, invoiceNumber });

  const fileName = `invoices/issued/${order.id}-${Date.now()}.pdf`;
  const file = bucket.file(fileName);

  await file.save(pdfBuffer, {
    resumable: false,
    metadata: {
      contentType: 'application/pdf',
      cacheControl: 'private, no-store',
    },
  });

  const publishUrl =
    status === DELIVERED_STATUS ||
    Boolean(order.invoiceStoragePath || order.invoiceUrl) ||
    options.publishEarly;
  const update = buildUpdatePayload(order, {
    invoiceNumber,
    fileName,
    bucketName: bucket.name,
    publishUrl,
  });

  if (Object.keys(update).length > 0) {
    await doc.ref.update(update);
  }

  if (deletePerOrder && !options.skipDelete) {
    await deleteOrderOldStorageFile(rawOrder, fileName);
  }

  return {
    id: order.id,
    orderNumber: order.orderNumber || null,
    invoiceNumber,
    bytes: pdfBuffer.length,
    fileName,
    invoiceStoragePath: publishUrl ? fileName : '(not published for non-delivered order)',
    status: 'regenerated',
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  validateProjectIsolation(process.env.FIREBASE_PROJECT_ID, 'production');

  if (!bucket || !bucket.name) {
    throw new Error('Firebase Storage bucket is not initialized.');
  }

  if (!bucket.name.includes(REQUIRED_PRODUCTION_ID)) {
    throw new Error(
      `Refusing to run: storage bucket "${bucket.name}" does not belong to production project "${REQUIRED_PRODUCTION_ID}".`
    );
  }

  const isTargetedRun = Boolean(options.orderId || options.limit);

  console.log('=== Regenerate PRODUCTION Order Invoices ===');
  console.log(`Mode:        ${options.apply ? 'APPLY (deletes old + writes to Storage + Firestore)' : 'DRY RUN (no writes or deletes)'}`);
  console.log(`Project:     ${process.env.FIREBASE_PROJECT_ID}`);
  console.log(`Bucket:      ${bucket.name}`);
  console.log(`Concurrency: ${options.concurrency}`);
  console.log(`Delete mode: ${options.skipDelete ? 'SKIPPED (--skip-delete)' : isTargetedRun ? 'Per-order old file only' : 'Full cleanup of invoices/ prefix'}`);

  let targetDocs = [];
  if (options.orderId) {
    const doc = await db.collection('orders').doc(options.orderId).get();
    if (!doc.exists) {
      throw new Error(`Order "${options.orderId}" not found in production database.`);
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
  const newStoragePaths = new Set();

  await runPool(targetDocs, options.concurrency, async (doc, idx) => {
    try {
      const res = await processOrder(doc, options, { deletePerOrder: isTargetedRun });
      succeeded += 1;
      if (res.fileName) {
        newStoragePaths.add(res.fileName);
      }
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

  let deleteSummary = { deleted: 0, found: 0, failed: 0 };
  if (!options.skipDelete && !isTargetedRun) {
    if (options.apply && failed > 0) {
      console.warn(
        `\nSkipping full Storage cleanup of "${INVOICE_STORAGE_PREFIX}" because ${failed} order(s) failed to regenerate.`
      );
    } else {
      deleteSummary = await deleteStaleInvoices({
        apply: options.apply,
        concurrency: options.concurrency,
        keepPaths: newStoragePaths,
      });
      if (deleteSummary.failed > 0) {
        failed += deleteSummary.failed;
      }
    }
  }

  console.log('\n=== Summary ===');
  if (!options.skipDelete && !isTargetedRun) {
    console.log(`Old files found:   ${deleteSummary.found}`);
    console.log(`Old files deleted: ${deleteSummary.deleted}`);
  }
  console.log(`Regenerated OK:    ${succeeded}`);
  console.log(`Failed:            ${failed}`);

  if (!options.apply) {
    console.log('\nDry run complete. Re-run with --apply to remove old invoices, upload regenerated PDFs, and update Firestore.');
  }

  if (failed > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('Production invoice regeneration failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => db.terminate());
