const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';

const { db } = require('../firebase/firebase-config');
const { setVendorStatus } = require('../routes/vendorRoutes');
const { createForVendor } = require('../routes/procurementRoutes');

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
  };
}

db.collection = name => ({
  doc: id => makeDocRef(`${name}/${id}`, id),
});

db.runTransaction = async callback => {
  const writes = new Map();
  const result = await callback({
    get: async ref => ({ id: ref.id, exists: records.has(ref.key), data: () => records.get(ref.key) }),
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

const vendorId = 'vendor00000000000002';

test('setVendorStatus disables and re-enables vendor and blocks procurements while disabled', async () => {
  records.set(`vendors/${vendorId}`, { name: 'Shakti Farms', category: 'Individual/Unregistered' });

  await assert.rejects(setVendorStatus(vendorId, { disabled: 'yes' }, 'admin-1'), { status: 400 });
  await assert.rejects(setVendorStatus('missing0000000000001', { disabled: true }, 'admin-1'), { status: 404 });

  const disabledRes = await setVendorStatus(vendorId, { disabled: true }, 'admin-1');
  assert.deepEqual(disabledRes, { id: vendorId, disabled: true });
  assert.equal(records.get(`vendors/${vendorId}`).disabled, true);

  await assert.rejects(createForVendor(vendorId, {
    user: { uid: 'admin-1' },
    body: {
      requestId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      receivedDate: '2026-12-16',
      product: 'Glass Jar 500ml',
      productId: 'prod-jar-500',
      quantity: 10,
      unit: 'pieces',
      ratePerUnit: 25,
      transportationCost: 0,
      gstMode: 'GST Not Applicable',
      paymentStatus: 'Pending',
      paymentMode: '',
    },
  }), { status: 400 });

  const enabledRes = await setVendorStatus(vendorId, { disabled: false }, 'admin-2');
  assert.deepEqual(enabledRes, { id: vendorId, disabled: false });
  assert.equal(records.get(`vendors/${vendorId}`).disabled, false);

  const createdId = await createForVendor(vendorId, {
    user: { uid: 'admin-2' },
    body: {
      requestId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      receivedDate: '2026-12-16',
      product: 'Glass Jar 500ml',
      productId: 'prod-jar-500',
      quantity: 10,
      unit: 'pieces',
      ratePerUnit: 25,
      transportationCost: 0,
      gstMode: 'GST Not Applicable',
      paymentStatus: 'Pending',
      paymentMode: '',
    },
  });
  assert.equal(createdId, 'cccccccc-cccc-cccc-cccc-cccccccccccc');
});
