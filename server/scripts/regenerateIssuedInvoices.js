// Regenerate Inventory invoices with the current template. See INVOICE_FLOW.md.
// Dry-run by default. --apply requires --confirm-project=<Firebase project ID>.
const { randomUUID, createHash } = require('node:crypto');

function parseOptions(args) {
  const options = { apply: false, deleteOld: false, order: null, limit: null, confirmProject: null };
  for (const arg of args) {
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--delete-old') options.deleteOld = true;
    else if (arg.startsWith('--order=')) options.order = arg.slice(8);
    else if (arg.startsWith('--limit=')) options.limit = Number(arg.slice(8));
    else if (arg.startsWith('--confirm-project=')) options.confirmProject = arg.slice(18);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.apply && options.dryRun) throw new Error('Choose --apply or --dry-run.');
  if (options.deleteOld && !options.apply) throw new Error('--delete-old requires --apply.');
  if (options.limit !== null && (!Number.isSafeInteger(options.limit) || options.limit < 1)) throw new Error('Invalid --limit.');
  if (options.order !== null && !/^[A-Za-z0-9_-]+$/.test(options.order)) throw new Error('Invalid --order.');
  return options;
}

function belongsToOrder(path, id) {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^invoices/(?:issued/)?${escaped}(?:-\\d+|-regen-[a-f0-9-]+)?\\.pdf$`).test(path);
}

function checksum(buffer) { return createHash('sha256').update(buffer).digest('hex'); }

async function saveVerified(bucket, path, pdf) {
  const file = bucket.file(path);
  await file.save(pdf, { resumable: false, preconditionOpts: { ifGenerationMatch: 0 },
    metadata: { contentType: 'application/pdf', cacheControl: 'private, no-store' } });
  const [stored] = await file.download();
  if (checksum(stored) !== checksum(pdf)) throw new Error(`Verification failed for ${path}`);
}

async function regenerate(doc, context, options) {
  const { db, bucket, FieldValue, invoiceStoragePath, ensureOrderInvoiceNumber, generateInvoicePdf } = context;
  const initial = doc.data();
  const oldPath = invoiceStoragePath(initial, bucket.name);
  if (!options.apply) {
    console.log(`DRY RUN ${doc.id}: ${oldPath || '(no stored PDF)'}`);
    return;
  }
  // Preserve the existing number; allocate one only for orders without a historical invoice.
  const ensured = await ensureOrderInvoiceNumber(db, doc.id, { serverTimestamp: () => FieldValue.serverTimestamp() });
  const fresh = await doc.ref.get();
  if (!fresh.exists) throw new Error('Order was deleted.');
  const order = fresh.data();
  if (invoiceStoragePath(order, bucket.name) !== oldPath) throw new Error('Invoice reference changed; retry later.');
  const runId = randomUUID();
  const archivePath = oldPath ? `invoice-archive/${doc.id}/${runId}.pdf` : null;
  let oldGeneration;
  if (oldPath) {
    const oldFile = bucket.file(oldPath);
    const [metadata] = await oldFile.getMetadata();
    oldGeneration = metadata.generation;
    if (!oldGeneration) throw new Error('Old object generation unavailable.');
    const [oldPdf] = await bucket.file(oldPath, { preconditionOpts: { ifGenerationMatch: oldGeneration } })
      .download({ validation: 'crc32c' });
    await saveVerified(bucket, archivePath, oldPdf);
  }
  const pdf = await generateInvoicePdf({ id: doc.id, ...order, invoiceNumber: ensured.invoiceNumber });
  if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Generated file is not a PDF.');
  const newPath = `invoices/issued/${doc.id}-regen-${runId}.pdf`;
  await saveVerified(bucket, newPath, pdf);
  const audit = db.collection('invoiceRegenerations').doc(runId);
  try {
    await db.runTransaction(async tx => {
      const current = await tx.get(doc.ref);
      if (!current.exists || !current.updateTime.isEqual(fresh.updateTime)) {
        throw new Error('Order changed during regeneration; retry later.');
      }
      tx.update(doc.ref, { invoiceNumber: ensured.invoiceNumber, invoiceStoragePath: newPath,
        invoiceStorageBucket: bucket.name, invoiceUrl: FieldValue.delete(), invoiceStatus: 'issued',
        invoiceRegeneratedAt: FieldValue.serverTimestamp() });
      tx.set(audit, { orderId: doc.id, invoiceNumber: ensured.invoiceNumber, oldPath, archivePath, newPath,
        bucket: bucket.name, createdAt: FieldValue.serverTimestamp(), oldDeleted: false });
    });
  } catch (error) {
    // A commit can succeed even if its response is lost. Keep the object for reconciliation.
    console.error(`Publication uncertain for ${doc.id}; retained ${newPath} and audit backup.`);
    throw error;
  }
  // Never delete an unrecognized path, a shared reference, or an unarchived object.
  if (options.deleteOld && oldPath) {
    if (!belongsToOrder(oldPath, doc.id)) throw new Error(`Published new PDF; old path needs manual review. Audit ${runId}.`);
    if ((context.references.get(oldPath)?.size || 0) > 1) {
      throw new Error(`Published new PDF; old object had multiple order references. Audit ${runId}.`);
    }
    const refs = await db.collection('orders').where('invoiceStoragePath', '==', oldPath).limit(1).get();
    const legacyRefs = order.invoiceUrl
      ? await db.collection('orders').where('invoiceUrl', '==', order.invoiceUrl).limit(1).get() : null;
    if (!refs.empty || (legacyRefs && !legacyRefs.empty)) {
      throw new Error(`Published new PDF; old object is still referenced. Audit ${runId}.`);
    }
    await bucket.file(oldPath, { preconditionOpts: { ifGenerationMatch: oldGeneration } }).delete();
    await audit.update({ oldDeleted: true, oldDeletedAt: FieldValue.serverTimestamp() });
  }
  console.log(`UPDATED ${doc.id}; audit ${runId}${archivePath ? `; backup ${archivePath}` : ''}`);
}

async function collectReferences(db, admin, bucketName, invoiceStoragePath) {
  const references = new Map();
  let cursor;
  do {
    let query = db.collection('orders').orderBy(admin.firestore.FieldPath.documentId()).limit(200);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    for (const doc of page.docs) {
      let path;
      try { path = invoiceStoragePath(doc.data(), bucketName); } catch { continue; }
      if (!path) continue;
      if (!references.has(path)) references.set(path, new Set());
      references.get(path).add(doc.id);
    }
    cursor = page.docs.at(-1);
    if (page.size < 200) break;
  } while (cursor);
  return references;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (!['testing', 'production'].includes(process.env.APP_ENV)) throw new Error('Set APP_ENV to testing or production.');
  const { projectId } = require('../env');
  if (options.apply && options.confirmProject !== projectId) throw new Error(`--confirm-project=${projectId} is required for --apply.`);
  const { db, bucket, FieldValue, admin } = require('../firebase/firebase-config');
  if (!bucket) throw new Error('Storage bucket unavailable.');
  const context = { db, bucket, FieldValue, ...require('../services/issuedInvoice'),
    ...require('../services/invoiceNumber'), ...require('../services/invoicePdf') };
  if (options.deleteOld) context.references = await collectReferences(db, admin, bucket.name, context.invoiceStoragePath);
  console.log(`${options.apply ? 'APPLY' : 'DRY RUN'} project=${projectId} bucket=${bucket.name}`);
  let count = 0, failed = 0, cursor;
  async function processDoc(doc) {
    const data = doc.data();
    const delivered = String(data.status || '').toLowerCase() === 'delivered';
    const eligible = data.orderSource !== 'admin_assisted' || (data.stockDeductionStatus === 'deducted' &&
      String(data.payment_status || '').trim().toLowerCase() === 'paid');
    if (!data.invoiceStoragePath && !data.invoiceUrl && !(delivered && eligible)) return;
    if (options.limit && count >= options.limit) return;
    count++;
    try { await regenerate(doc, context, options); }
    catch (error) { failed++; console.error(`FAILED ${doc.id}: ${error.message}`); }
  }
  if (options.order) {
    const doc = await db.collection('orders').doc(options.order).get();
    if (!doc.exists) throw new Error('Order not found.');
    await processDoc(doc);
  } else {
    do {
      let query = db.collection('orders').orderBy(admin.firestore.FieldPath.documentId()).limit(200);
      if (cursor) query = query.startAfter(cursor);
      const page = await query.get();
      for (const doc of page.docs) {
        await processDoc(doc);
        if (options.limit && count >= options.limit) break;
      }
      cursor = page.docs.at(-1);
      if (page.size < 200 || (options.limit && count >= options.limit)) break;
    } while (cursor);
  }
  console.log(`Matched ${count}; failed ${failed}.`);
  if (failed) process.exitCode = 1;
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { parseOptions, belongsToOrder, checksum, regenerate };
