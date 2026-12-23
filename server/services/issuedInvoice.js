const { generateInvoicePdf } = require('./invoicePdf');
const { ensureOrderInvoiceNumber } = require('./invoiceNumber');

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

async function issueInvoice({ db, bucket, orderId, serverTimestamp, generatePdf = generateInvoicePdf }) {
  if (!bucket) throw new Error('Invoice storage is unavailable.');
  const ref = db.collection('orders').doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Order not found.');
  const order = snap.data();
  if (String(order.status).toLowerCase() !== 'delivered') throw new Error('Order is not delivered.');
  if (order.orderSource === 'admin_assisted' && (order.stockDeductionStatus !== 'deducted' ||
      String(order.payment_status || '').trim().toLowerCase() !== 'paid')) {
    throw new Error('Assisted order is not ready for invoicing.');
  }
  // Keep already issued historical invoices intact.
  if (order.invoiceStoragePath || order.invoiceUrl) {
    return { path: invoiceStoragePath(order, bucket.name), invoiceNumber: order.invoiceNumber };
  }
  const ensured = await ensureOrderInvoiceNumber(db, orderId, { serverTimestamp });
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

module.exports = { invoiceStoragePath, readIssuedInvoice, issueInvoice };
