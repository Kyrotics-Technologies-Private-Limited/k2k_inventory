const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';

const { db } = require('../firebase/firebase-config');
const {
  createForVendor,
  recordPayment,
  getPaymentAttachment,
  updateProcurement,
} = require('../routes/procurementRoutes');

const records = new Map();
beforeEach(() => records.clear());

function makeDocRef(key, id) {
  return {
    id,
    key,
    get: async () => ({ id, exists: records.has(key), data: () => records.get(key) }),
    create: async data => {
      if (records.has(key)) {
        const err = new Error('Already exists');
        err.code = 6;
        throw err;
      }
      records.set(key, data);
    },
    collection: sub => ({
      doc: subId => makeDocRef(`${key}/${sub}/${subId}`, subId),
    }),
  };
}

db.collection = name => ({
  doc: id => makeDocRef(`${name}/${id}`, id),
});

db.runTransaction = async callback => {
  const writes = new Map();
  const result = await callback({
    get: async ref => ({ id: ref.id, exists: records.has(ref.key), data: () => records.get(ref.key) }),
    getAll: async (...refs) => refs.map(ref => ({ id: ref.id, exists: records.has(ref.key), data: () => records.get(ref.key) })),
    set: (ref, data) => writes.set(ref.key, data),
    create: (ref, data) => {
      assert.equal(records.has(ref.key), false);
      writes.set(ref.key, data);
    },
    update: (ref, updates) => {
      const existing = records.get(ref.key);
      assert.ok(existing, `Expected existing record at ${ref.key}`);
      writes.set(ref.key, { ...existing, ...updates });
    },
  });
  for (const [key, data] of writes) records.set(key, data);
  return result;
};

const vendorId = 'vendor00000000000001';
const procurementId = 'proc0000000000000001';
const req1 = '11111111-1111-1111-1111-111111111111';
const req2 = '22222222-2222-2222-2222-222222222222';
const req3 = '33333333-3333-3333-3333-333333333333';
const samplePngBase64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d,
]).toString('base64');

test('black and yellow mustard seed procurements retain their names and share one stock balance', async () => {
  records.set(`vendors/${vendorId}`, { name: 'Supplier', category: 'Business' });
  const body = { vendorId, receivedDate: '2026-12-10', unit: 'kg', gstMode: 'GST Not Applicable', paymentStatus: 'Pending', paymentMode: '' };
  const black = { ...body, requestId: req1, product: 'Black Mustard Seed', quantity: 30, ratePerUnit: 50 };
  const yellow = { ...body, requestId: req2, product: 'Yellow Mustard Seed', quantity: 20, ratePerUnit: 60 };
  await createForVendor(vendorId, { user: { uid: 'admin' }, body: black });
  await createForVendor(vendorId, { user: { uid: 'admin' }, body: yellow });
  await createForVendor(vendorId, { user: { uid: 'admin' }, body: yellow });
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 50000);
  assert.deepEqual([...records.keys()].filter(key => key.startsWith('stockBalances/')), ['stockBalances/mustardSeed']);
  assert.equal(records.get(`procurements/${req1}`).product, 'Black Mustard Seed');
  assert.equal(records.get(`procurements/${req2}`).product, 'Yellow Mustard Seed');
  assert.equal(records.get(`procurements/${req2}`).totalCost, 1200);
  await updateProcurement(req2, { ...yellow, revision: 0, product: 'Black Mustard Seed' }, 'admin');
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 50000);
  await updateProcurement(req2, { ...yellow, revision: 1, quantity: 25 }, 'admin');
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 55000);
  await assert.rejects(createForVendor(vendorId, { user: { uid: 'admin' }, body: { ...yellow, requestId: req3, unit: 'pieces' } }), { status: 400 });
});

test('edit updates procurement without changing its creator and adjusts stock only by the difference', async () => {
  records.set(`vendors/${vendorId}`, { name: 'Supplier', category: 'Business' });
  const body = { vendorId, requestId: req1, receivedDate: '2026-12-10', product: 'Mustard Seed', quantity: 10, unit: 'kg', ratePerUnit: 50, gstMode: 'GST Not Applicable', paymentStatus: 'Pending', paymentMode: '' };
  await createForVendor(vendorId, { user: { uid: 'original-admin' }, body });
  const key = `procurements/${req1}`;
  const createdAt = records.get(key).createdAt;
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 10000);
  await updateProcurement(req1, { ...body, revision: 0, quantity: 12, createdBy: 'forged-admin', reference: 'corrected' }, 'editing-admin');
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 12000);
  assert.equal(records.get(key).createdBy, 'original-admin');
  assert.equal(records.get(key).createdAt, createdAt);
  assert.equal(records.get(key).updatedBy, 'editing-admin');
  assert.equal(records.get(key).totalCost, 600);
  await assert.rejects(updateProcurement(req1, { ...body, revision: 0 }, 'editing-admin'), { status: 409 });
  await updateProcurement(req1, { ...body, revision: 1, quantity: 8 }, 'editing-admin');
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 8000);
  records.set('stockBalances/mustardSeed', { unit: 'g', quantity: 1000 });
  await assert.rejects(updateProcurement(req1, { ...body, revision: 2, quantity: 2 }, 'editing-admin'), { status: 409 });
  assert.equal(records.get(key).quantity, 8);
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 1000);
});

test('edit preserves installments and rejects a stale revision or total below recorded payments', async () => {
  records.set(`vendors/${vendorId}`, { name: 'Supplier', category: 'Business' });
  const body = { vendorId, requestId: req1, receivedDate: '2026-12-10', product: 'Glass Jar', quantity: 10, unit: 'pieces', ratePerUnit: 50, gstMode: 'GST Not Applicable', paymentStatus: 'Pending', paymentMode: '' };
  await createForVendor(vendorId, { user: { uid: 'original-admin' }, body });
  await recordPayment(req1, { requestId: req2, paidDate: '2026-12-11', amount: 200, paymentMode: 'Offline' }, 'payment-admin');
  const key = `procurements/${req1}`;
  const payments = records.get(key).payments;
  await assert.rejects(updateProcurement(req1, { ...body, revision: 0 }, 'editing-admin'), { status: 409 });
  await assert.rejects(updateProcurement(req1, { ...body, revision: 1, quantity: 2 }, 'editing-admin'), { status: 400 });
  await updateProcurement(req1, { ...body, revision: 1, quantity: 12, paymentStatus: 'Paid' }, 'editing-admin');
  assert.deepEqual(records.get(key).payments, payments);
  assert.equal(records.get(key).paidAmount, 200);
  assert.equal(records.get(key).balanceDue, 400);
  assert.equal(records.get(key).paymentStatus, 'Partial');
});

test('replacing the procurement invoice preserves the initial installment evidence', async () => {
  records.set(`vendors/${vendorId}`, { name: 'Supplier', category: 'Business' });
  const body = { vendorId, requestId: req1, receivedDate: '2026-12-10', product: 'Glass Jar', quantity: 10, unit: 'pieces', ratePerUnit: 50, gstMode: 'GST Not Applicable', paymentStatus: 'Partial', paidAmount: 100, paymentMode: 'Offline', attachment: { name: 'original.png', base64: samplePngBase64 } };
  await createForVendor(vendorId, { user: { uid: 'original-admin' }, body });
  await recordPayment(req1, { requestId: req2, paidDate: '2026-12-11', amount: 100, paymentMode: 'Offline' }, 'payment-admin');
  await updateProcurement(req1, { ...body, revision: 1, attachment: { name: 'replacement.png', base64: samplePngBase64 } }, 'editing-admin');
  assert.equal(records.get(`procurements/${req1}`).attachmentName, 'replacement.png');
  assert.equal((await getPaymentAttachment(req1, 'initial')).name, 'original.png');
});

test('createForVendor initializes payments ledger and settles Pending -> Partial -> Paid', async () => {
  records.set(`vendors/${vendorId}`, { name: 'Kisan Agro', category: 'Business' });

  const createdId = await createForVendor(vendorId, {
    user: { uid: 'admin-1' },
    body: {
      requestId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      receivedDate: '2026-12-10',
      product: 'Glass Jar 500ml',
      productId: 'prod-jar-500',
      quantity: 100,
      unit: 'pieces',
      ratePerUnit: 50,
      transportationCost: 0,
      gstMode: 'GST Not Applicable',
      paymentStatus: 'Pending',
      paymentMode: '',
    },
  });
  assert.equal(createdId, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

  const created = records.get(`procurements/${createdId}`);
  assert.equal(created.totalCost, 5000);
  assert.equal(created.paidAmount, 0);
  assert.equal(created.balanceDue, 5000);
  assert.deepEqual(created.payments, []);

  // Replace key with valid 20-char procurement ID for recordPayment validation
  records.set(`procurements/${procurementId}`, created);

  // First installment: Partial Online payment with UTR + attachment
  const first = await recordPayment(procurementId, {
    requestId: req1,
    paidDate: '2026-12-12',
    amount: 2000,
    paymentMode: 'Online',
    transactionId: 'UTR-12345',
    notes: 'Advance installment',
    attachment: { name: 'upi-receipt.png', base64: samplePngBase64 },
  }, 'admin-1');

  assert.equal(first.replayed, false);
  assert.equal(first.paymentStatus, 'Partial');
  assert.equal(first.paidAmount, 2000);
  assert.equal(first.balanceDue, 3000);
  assert.equal(first.payments.length, 1);
  assert.equal(first.payments[0].attachmentName, 'upi-receipt.png');

  // Idempotent retry with same requestId
  const retry = await recordPayment(procurementId, {
    requestId: req1,
    paidDate: '2026-12-12',
    amount: 2000,
    paymentMode: 'Online',
    transactionId: 'UTR-12345',
  }, 'admin-1');
  assert.equal(retry.replayed, true);
  assert.equal(retry.paidAmount, 2000);
  assert.equal(records.get(`procurements/${procurementId}`).payments.length, 1);

  // Attachment is stored in child subcollection and retrievable
  const savedFile = await getPaymentAttachment(procurementId, req1);
  assert.equal(savedFile.name, 'upi-receipt.png');
  assert.ok(Buffer.isBuffer(savedFile.bytes));

  // Overpayment rejected
  await assert.rejects(recordPayment(procurementId, {
    requestId: req2,
    paidDate: '2026-12-13',
    amount: 3500,
    paymentMode: 'Offline',
  }, 'admin-1'), { status: 400 });

  // Final settlement
  const finalPay = await recordPayment(procurementId, {
    requestId: req2,
    paidDate: '2026-12-14',
    amount: 3000,
    paymentMode: 'Offline',
    notes: 'Final cash settlement',
  }, 'admin-2');

  assert.equal(finalPay.paymentStatus, 'Paid');
  assert.equal(finalPay.paidAmount, 5000);
  assert.equal(finalPay.balanceDue, 0);
  assert.equal(finalPay.payments.length, 2);

  const stored = records.get(`procurements/${procurementId}`);
  assert.equal(stored.paymentStatus, 'Paid');
  assert.equal(stored.paymentMode, 'Offline');
  assert.equal(stored.transactionId, '');

  // Already paid procurement rejects further payments
  await assert.rejects(recordPayment(procurementId, {
    requestId: req3,
    paidDate: '2026-12-15',
    amount: 10,
    paymentMode: 'Offline',
  }, 'admin-2'), { status: 400 });
});

test('recordPayment preserves legacy Partial paidAmount when payments array is absent', async () => {
  records.set(`procurements/${procurementId}`, {
    vendorId,
    receivedDate: '2026-12-01',
    totalCost: 1500,
    paymentStatus: 'Partial',
    paymentMode: 'Online',
    transactionId: 'OLD-UTR-99',
    paidAmount: 500,
    balanceDue: 1000,
    attachmentName: 'initial-bill.png',
    attachment: { name: 'initial-bill.png', bytes: Buffer.from('test') },
  });

  const res = await recordPayment(procurementId, {
    requestId: req1,
    paidDate: '2026-12-15',
    amount: 1000,
    paymentMode: 'Online',
    transactionId: 'NEW-UTR-100',
  }, 'admin-1');

  assert.equal(res.paymentStatus, 'Paid');
  assert.equal(res.paidAmount, 1500);
  assert.equal(res.balanceDue, 0);
  assert.equal(res.payments.length, 2);
  assert.equal(res.payments[0].id, 'initial');
  assert.equal(res.payments[0].amount, 500);
  assert.equal(res.payments[0].transactionId, 'OLD-UTR-99');
  assert.equal(res.payments[1].id, req1);
  assert.equal(res.payments[1].amount, 1000);

  const initialFile = await getPaymentAttachment(procurementId, 'initial');
  assert.equal(initialFile.name, 'initial-bill.png');
});
