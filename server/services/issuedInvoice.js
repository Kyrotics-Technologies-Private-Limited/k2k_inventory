const { generateInvoicePdf } = require('./invoicePdf');
const { ensureOrderInvoiceNumber } = require('./invoiceNumber');
const { validateInvoiceSnapshot, parseDate } = require('./gstr1ReportService');

// Only accept invoice objects in the configured bucket. Never fetch a URL from an order.
function invoiceStoragePath(order, bucketName) {
  if (order.invoiceStoragePath) {
    if (order.invoiceStorageBucket && order.invoiceStorageBucket !== bucketName) {
      throw new Error('Invoice bucket does not match the configured bucket.');
    }
    const path = String(order.invoiceStoragePath);
    if (!path.startsWith('invoices/') || path.includes('..')) throw new Error('Invalid invoice path.');
    return path;
  }
  if (!order.invoiceUrl) return null;
  const url = new URL(order.invoiceUrl);
  let bucket, path;
  if (url.protocol === 'https:' && url.hostname === 'firebasestorage.googleapis.com') {
    const match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (match) [, bucket, path] = match;
  } else if (url.protocol === 'https:' && url.hostname === 'storage.googleapis.com') {
    const match = url.pathname.match(/^\/([^/]+)\/(.+)$/);
    if (match) [, bucket, path] = match;
  }
  if (bucket) bucket = decodeURIComponent(bucket);
  if (path) path = decodeURIComponent(path);
  if (bucket !== bucketName || !path?.startsWith('invoices/') || path.includes('..')) {
    throw new Error('Legacy invoice is outside the configured invoice bucket.');
  }
  return path;
}

async function readIssuedInvoice(order, bucket) {
  if (!bucket) throw new Error('Invoice storage is unavailable.');
  const path = invoiceStoragePath(order, bucket.name);
  if (!path) return null;
  const [pdf] = await bucket.file(path).download();
  return pdf;
}

function isDistributorInvoiceOrder(order) {
  return order?.orderSource !== 'admin_assisted' &&
    (order?.orderChannel === 'offline' || Boolean(order?.distributorId));
}

function canIssueDistributorInvoice(order) {
  if (!isDistributorInvoiceOrder(order)) return false;
  // Preserve access to an already-issued invoice after a return/cancellation,
  // but never issue a new sales invoice for a cancelled or returned sale.
  if (order.invoiceStoragePath || order.invoiceUrl) return true;
  return ['placed', 'processing', 'shipped', 'out for delivery', 'delivered']
    .includes(String(order.status || '').toLowerCase());
}
// The earlier issuance policy is intentionally isolated to the testing project.
function testingEarlyInvoicesEnabled() {
  return process.env.APP_ENV === 'testing' && process.env.FIREBASE_PROJECT_ID === 'univillage-testing-a640c';
}

function canIssueOnlineInvoice(order, allowEarlyOnlineIssue = false) {
  const status = String(order?.status || '').toLowerCase();
  return status === 'delivered' || (allowEarlyOnlineIssue && testingEarlyInvoicesEnabled() &&
    ['processing', 'shipped', 'out for delivery'].includes(status));
}

function testingIssuanceReviewReason(order) {
  if (String(order.invoiceStatus || '').toLowerCase() === 'issued' && !order.invoiceStoragePath && !order.invoiceUrl) {
    return 'Issued status without verified PDF reference';
  }
  if (order.invoiceDate && !parseDate(order.invoiceDate)) return 'Invalid stored invoice date';
  return validateInvoiceSnapshot(order).reason;
}

async function issueInvoice({ db, bucket, orderId, serverTimestamp, generatePdf = generateInvoicePdf, allowEarlyOnlineIssue = false }) {
  if (!bucket) throw new Error('Invoice storage is unavailable.');
  const ref = db.collection('orders').doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Order not found.');
  const order = snap.data();
  if (isDistributorInvoiceOrder(order)) {
    if (!canIssueDistributorInvoice(order)) throw new Error('Distributor sale is not eligible for invoicing.');
  } else if (!canIssueOnlineInvoice(order, allowEarlyOnlineIssue)) {
    throw new Error('Order is not delivered or eligible for testing early invoice issuance.');
  }
  if (order.orderSource === 'admin_assisted' && (order.stockDeductionStatus !== 'deducted' ||
      String(order.payment_status || '').trim().toLowerCase() !== 'paid')) {
    throw new Error('Assisted order is not ready for invoicing.');
  }
  // Keep already issued historical invoices intact.
  if (order.invoiceStoragePath || order.invoiceUrl) {
    return { path: invoiceStoragePath(order, bucket.name), invoiceNumber: order.invoiceNumber };
  }
  const ensureInvoiceDate = allowEarlyOnlineIssue && testingEarlyInvoicesEnabled();
  if (ensureInvoiceDate && !isDistributorInvoiceOrder(order)) {
    const reason = testingIssuanceReviewReason(order);
    if (reason) throw new Error(reason);
  }
  const ensured = await ensureOrderInvoiceNumber(db, orderId, { serverTimestamp, ensureInvoiceDate });
  const path = `invoices/issued/${orderId}.pdf`;
  const file = bucket.file(path);
  // A retry can recover an upload that succeeded before the Firestore update.
  const [exists] = await file.exists();
  if (!exists) {
    const pdf = await generatePdf(ensured.orderData);
    try {
      await file.save(pdf, {
        resumable: false,
        preconditionOpts: { ifGenerationMatch: 0 },
        metadata: { contentType: 'application/pdf', cacheControl: 'private, no-store' },
      });
    } catch (error) {
      // Another request may have won the create-only upload.
      if (Number(error.code) !== 412) throw error;
    }
  }
  await ref.update({
    invoiceStoragePath: path,
    invoiceStorageBucket: bucket.name,
    invoiceStatus: 'issued',
    invoiceIssuedAt: serverTimestamp(),
  });
  return { path, invoiceNumber: ensured.invoiceNumber };
}

module.exports = { invoiceStoragePath, readIssuedInvoice, issueInvoice, isDistributorInvoiceOrder, canIssueDistributorInvoice, canIssueOnlineInvoice, testingEarlyInvoicesEnabled, testingIssuanceReviewReason };
