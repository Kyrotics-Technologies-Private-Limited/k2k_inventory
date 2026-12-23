const { test } = require('node:test');
const assert = require('node:assert/strict');
const { issueInvoice, readIssuedInvoice, invoiceStoragePath } = require('../services/issuedInvoice');

function fixture() {
  const order = { status: 'Delivered', invoiceNumber: 'UV/ON/2627/00001' };
  const objects = new Map();
  const ref = { get: async () => ({ exists: true, data: () => ({ ...order }) }),
    update: async patch => Object.assign(order, patch) };
  const db = { collection: () => ({ doc: () => ref }),
    runTransaction: async fn => fn({ get: async () => ({ exists: true, id: 'a', data: () => ({ ...order }) }) }) };
  const bucket = { name: 'test-bucket', file: path => ({
    exists: async () => [objects.has(path)],
    save: async (pdf, options) => {
      assert.equal(options.preconditionOpts.ifGenerationMatch, 0);
      if (objects.has(path)) throw Object.assign(new Error('exists'), { code: 412 });
      objects.set(path, pdf);
    },
    download: async () => { if (!objects.has(path)) throw new Error('missing'); return [objects.get(path)]; },
  }) };
  return { order, objects, db, bucket, orderId: 'a', serverTimestamp: () => 'now' };
}

test('Inventory issues once and reads the same private object on retries', async () => {
  const f = fixture();
  let renders = 0;
  const options = { ...f, generatePdf: async () => { renders++; return Buffer.from('%PDF-issued'); } };
  await issueInvoice(options);
  await issueInvoice(options);
  assert.equal(renders, 1);
  assert.equal(f.order.invoiceStatus, 'issued');
  assert.equal(f.order.invoiceUrl, undefined);
  assert.equal((await readIssuedInvoice(f.order, f.bucket)).toString(), '%PDF-issued');
});

test('retry recovers an uploaded object and failed uploads do not publish a reference', async () => {
  const f = fixture();
  await assert.rejects(issueInvoice({ ...f, generatePdf: async () => { throw new Error('render failed'); } }));
  assert.equal(f.order.invoiceStoragePath, undefined);
  f.objects.set('invoices/issued/a.pdf', Buffer.from('%PDF-recovered'));
  await issueInvoice({ ...f, generatePdf: async () => { throw new Error('must not render'); } });
  assert.equal((await readIssuedInvoice(f.order, f.bucket)).toString(), '%PDF-recovered');
});

test('reject foreign storage URLs and orders that are not ready', async () => {
  const f = fixture();
  assert.throws(() => invoiceStoragePath({ invoiceUrl: 'https://storage.googleapis.com/other/invoices/a.pdf' }, f.bucket.name));
  f.order.status = 'Processing';
  await assert.rejects(issueInvoice(f), /not delivered/);
  f.order.status = 'Delivered';
  f.order.orderSource = 'admin_assisted';
  await assert.rejects(issueInvoice(f), /not ready/);
});
