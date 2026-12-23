const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseOptions, belongsToOrder, regenerate } = require('../scripts/regenerateIssuedInvoices');

test('regeneration options require explicit deletion and validate scope', () => {
  assert.equal(parseOptions([]).apply, false);
  assert.throws(() => parseOptions(['--delete-old']));
  assert.throws(() => parseOptions(['--apply', '--dry-run']));
  assert.throws(() => parseOptions(['--limit=0']));
  assert.equal(parseOptions(['--apply', '--confirm-project=project']).confirmProject, 'project');
  assert.equal(belongsToOrder('invoices/issued/abc-regen-123-ab.pdf', 'abc'), true);
  assert.equal(belongsToOrder('invoices/abc123.pdf', 'abc'), false);
});

test('backup and publication precede deletion of the old invoice', async () => {
  const oldPath = 'invoices/abc.pdf';
  const objects = new Map([[oldPath, Buffer.from('%PDF-old')]]);
  const events = [];
  let order = { invoiceStoragePath: oldPath, invoiceNumber: 'UV/ON/2627/00001' };
  const ref = { get: async () => ({ exists: true, data: () => order, updateTime: { isEqual: () => true } }) };
  const doc = { id: 'abc', ref, data: () => order };
  const bucket = { name: 'bucket', file: path => ({
    getMetadata: async () => [{ generation: '1' }],
    download: async () => [objects.get(path)],
    save: async pdf => { objects.set(path, pdf); events.push('save'); },
    delete: async () => { events.push('delete'); objects.delete(path); },
  }) };
  const audit = { update: async () => {} };
  const db = { collection: name => name === 'invoiceRegenerations' ? { doc: () => audit } : ({
    where: () => ({ limit: () => ({ get: async () => ({ empty: true }) }) }),
  }), runTransaction: async fn => fn({ get: ref => ref.get(), update: (_, patch) => { order = { ...order, ...patch }; events.push('publish'); }, set: () => {} }) };
  const context = { db, bucket, references: new Map([[oldPath, new Set(['abc'])]]),
    FieldValue: { delete: () => null, serverTimestamp: () => 'now' },
    invoiceStoragePath: o => o.invoiceStoragePath, ensureOrderInvoiceNumber: async () => ({ invoiceNumber: order.invoiceNumber }),
    generateInvoicePdf: async () => Buffer.from('%PDF-new') };
  await regenerate(doc, context, { apply: true, deleteOld: true });
  assert.deepEqual(events, ['save', 'save', 'publish', 'delete']);
  assert.equal(objects.has(oldPath), false);
  assert.equal([...objects.keys()].filter(p => p.startsWith('invoice-archive/')).length, 1);
});
