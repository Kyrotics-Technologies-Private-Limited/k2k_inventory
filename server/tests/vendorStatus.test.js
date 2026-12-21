const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';

const { db } = require('../firebase/firebase-config');
const { setVendorStatus } = require('../routes/vendorRoutes');
const { partyFields } = require('../routes/vendorHelpers');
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

test('partyFields allows optional PAN and Aadhaar for both Individual/Unregistered and Business vendors while validating format when provided', () => {
  const individual = partyFields({
    category: 'Individual/Unregistered',
    name: 'Ramesh Kumar',
    phone: '+91 98765 43210',
    role: 'Farmer',
    village: 'Rampur',
    district: 'Nadia',
    state: 'West Bengal',
    pincode: '741101',
    aadharNumber: '',
    pan: '',
  }, { entityLabel: 'vendor', roleLabel: 'supplier role', roles: ['Farmer', 'Aggregator', 'Local Supplier'] });
  assert.equal(individual.pan, '');
  assert.equal(individual.aadharNumber, '');

  const business = partyFields({
    category: 'Business',
    name: 'Green Harvest Foods Pvt. Ltd.',
    proprietorName: 'Sita Devi',
    businessType: 'Private Limited Company',
    contactName: 'Sita Devi',
    phone: '+91 98765 43210',
    village: 'Rampur',
    district: 'Nadia',
    state: 'West Bengal',
    pincode: '741101',
    gstRegistered: 'Not provided',
  }, { entityLabel: 'vendor', roleLabel: 'supplier role', roles: ['Farmer', 'Aggregator', 'Local Supplier'] });
  assert.equal(business.pan, '');
  assert.equal(business.aadharNumber, '');

  const withIds = partyFields({
    category: 'Business',
    name: 'Green Harvest Foods Pvt. Ltd.',
    proprietorName: 'Sita Devi',
    businessType: 'Private Limited Company',
    contactName: 'Sita Devi',
    phone: '+91 98765 43210',
    village: 'Rampur',
    district: 'Nadia',
    state: 'West Bengal',
    pincode: '741101',
    aadharNumber: '123456789012',
    gstRegistered: 'Not provided',
    pan: 'abcde1234f',
  }, { entityLabel: 'vendor', roleLabel: 'supplier role', roles: ['Farmer', 'Aggregator', 'Local Supplier'] });
  assert.equal(withIds.pan, 'ABCDE1234F');
  assert.equal(withIds.aadharNumber, '123456789012');

  assert.throws(() => partyFields({
    category: 'Individual/Unregistered',
    name: 'Ramesh Kumar',
    phone: '+91 98765 43210',
    role: 'Farmer',
    village: 'Rampur',
    district: 'Nadia',
    state: 'West Bengal',
    pincode: '741101',
    pan: 'INVALID',
  }, { entityLabel: 'vendor', roleLabel: 'supplier role', roles: ['Farmer', 'Aggregator', 'Local Supplier'] }), {
    message: 'Enter a valid PAN.',
    status: 400,
  });

  assert.throws(() => partyFields({
    category: 'Business',
    name: 'Green Harvest Foods Pvt. Ltd.',
    proprietorName: 'Sita Devi',
    businessType: 'Private Limited Company',
    contactName: 'Sita Devi',
    phone: '+91 98765 43210',
    village: 'Rampur',
    district: 'Nadia',
    state: 'West Bengal',
    pincode: '741101',
    gstRegistered: 'Not provided',
    aadharNumber: '12345',
  }, { entityLabel: 'vendor', roleLabel: 'supplier role', roles: ['Farmer', 'Aggregator', 'Local Supplier'] }), {
    message: 'Enter a valid Aadhaar number.',
    status: 400,
  });
});
