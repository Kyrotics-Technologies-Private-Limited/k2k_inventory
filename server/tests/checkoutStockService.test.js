const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';
process.env.WAREHOUSE_VARIANTS = JSON.stringify({
  ghee100: { productId: 'ghee', variantId: '100' },
  ghee250: { productId: 'ghee', variantId: '250' },
  ghee500: { productId: 'ghee', variantId: '500' },
  mustardOil1L: { productId: 'oil', variantId: '1L' },
  mustardOil2L: { productId: 'oil', variantId: '2L' },
  mustardOil3L: { productId: 'oil', variantId: '3L' },
});

const { db } = require('../firebase/firebase-config');
const records = new Map();
let sequence = 0;
let tail = Promise.resolve();

function ref(path) {
  return { path, id: path.split('/').at(-1), get: async () => read(ref(path)) };
}

function read(reference) {
  return { ref: reference, exists: records.has(reference.path), data: () => records.get(reference.path) };
}

db.doc = ref;
db.getAll = async (...refs) => refs.map(read);
db.collection = name => ({
  doc: (id = `generated-${++sequence}`) => ref(`${name}/${id}`),
  get: async () => ({
    docs: [...records.keys()].filter(path => path.startsWith(`${name}/`)).map(path => ({
      id: path.split('/').at(-1), data: () => records.get(path),
    })),
  }),
});
db.runTransaction = callback => {
  const result = tail.then(async () => {
    const writes = new Map();
    const response = await callback({
      get: async reference => read(reference),
      getAll: db.getAll,
      set: (reference, data) => writes.set(reference.path, data),
      update: (reference, data) => {
        assert.ok(records.has(reference.path), `${reference.path} must exist`);
        writes.set(reference.path, { ...records.get(reference.path), ...data });
      },
      create: (reference, data) => {
        assert.ok(!records.has(reference.path), `${reference.path} must be unique`);
        writes.set(reference.path, data);
      },
    });
    for (const [path, data] of writes) records.set(path, data);
    return response;
  });
  tail = result.catch(() => {});
  return result;
};

const { createOrder, cancelOrder, adminUpdateOrderStatus } = require('../controllers/orderController');
const { getComboAvailability } = require('../services/checkoutStockService');

function variant(productId, variantId, quantity) {
  records.set(`products/${productId}/variants/${variantId}`, {
    units_in_stock: quantity, inStock: quantity > 0, price: 100,
  });
}

beforeEach(() => {
  records.clear();
  records.set('users/customer', { name: 'Owner', phone: '+15555550123' });
  for (const [id, quantity] of [['1L', 10], ['2L', 5], ['3L', 3]]) variant('oil', id, quantity);
  variant('ghee', '250', 3);
  variant('tea', 'regular', 4);
  records.set('stockBalances/mustardOil1L', { quantity: 10 });
  records.set('stockBalances/ghee250', { quantity: 3 });
  records.set('combos/mixed', {
    status: 'active', name: 'Mixed combo', units_in_stock: 99,
    items: [
      { productId: 'ghee', variantId: '250', quantity: 1 },
      { productId: 'oil', variantId: '2L', quantity: 1 },
      { productId: 'oil', variantId: '3L', quantity: 1 },
      { productId: 'tea', variantId: 'regular', quantity: 2 },
    ],
  });
});

async function request(controller, body, params = {}) {
  const response = {
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; return this; },
  };
  await controller({ user: { uid: 'customer', claims: { phone_number: '+15555550123' } }, body, params }, response);
  return response;
}

const oil = (variantId, quantity = 1) => ({ productId: 'oil', variantId, quantity });
const combo = { comboId: 'mixed', quantity: 1 };

test('combo and standalone sales aggregate stock and restore the original quantities once', async () => {
  assert.deepEqual(await getComboAvailability([records.get('combos/mixed')]), [2]);
  const order = await request(createOrder, { items: [combo, oil('3L')], total_amount: 200 });
  assert.equal(order.code, 201);
  const { orderId } = order.data;
  const deduction = records.get(`orders/${orderId}`).stockDeduction;
  assert.deepEqual(deduction.warehouse, { ghee250: 1, mustardOil1L: 8 });
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 2);
  assert.equal(records.get('stockBalances/ghee250').quantity, 2);
  assert.equal(records.get('products/oil/variants/2L').units_in_stock, 1);
  assert.equal(records.get('products/oil/variants/3L').units_in_stock, 0);
  assert.equal(records.get('products/tea/variants/regular').units_in_stock, 2);
  assert.equal(records.get(`stockMovements/sale-${orderId}`).changes.length, 2);

  records.delete('combos/mixed');
  const cancellations = await Promise.all([
    request(cancelOrder, {}, { orderId }), request(cancelOrder, {}, { orderId }),
  ]);
  assert.deepEqual(cancellations.map(result => result.code), [200, 200]);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 10);
  assert.equal(records.get('stockBalances/ghee250').quantity, 3);
  assert.equal(records.get('products/oil/variants/3L').units_in_stock, 3);
  assert.equal(records.get('products/tea/variants/regular').units_in_stock, 4);
  assert.equal(records.get(`stockMovements/saleReversal-${orderId}`).changes.length, 2);
});

test('an oversize mixed cart writes nothing and competing purchases share the same balance', async () => {
  const before = [...records.entries()];
  const rejected = await request(createOrder, { items: [combo, oil('3L', 2)], total_amount: 200 });
  assert.equal(rejected.code, 409);
  assert.deepEqual([...records.entries()], before);
  const orders = await Promise.all([
    request(createOrder, { items: [oil('3L', 2)], total_amount: 200 }),
    request(createOrder, { items: [oil('3L', 2)], total_amount: 200 }),
  ]);
  assert.deepEqual(orders.map(order => order.code), [201, 409]);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 4);
});

test('cancelling a historical managed order flags it for reconciliation', async () => {
  records.set('orders/historical', { userId: 'customer', status: 'Placed', items: [oil('3L')] });
  const result = await request(cancelOrder, {}, { orderId: 'historical' });
  assert.equal(result.code, 200);
  assert.equal(records.get('orders/historical').warehouseRestockReviewRequired, true);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 10);
});

test('an admin return restores every line once, including ordinary variants', async () => {
  const order = await request(createOrder, {
    items: [oil('2L'), { productId: 'tea', variantId: 'regular', quantity: 1 }],
    total_amount: 200,
  });
  assert.equal(order.code, 201);
  const { orderId } = order.data;
  assert.equal(records.get('products/tea/variants/regular').units_in_stock, 3);
  for (let retry = 0; retry < 2; retry++) {
    const result = await request(adminUpdateOrderStatus, { status: 'Returned' }, { orderId });
    assert.equal(result.code, 200);
  }
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 10);
  assert.equal(records.get('products/tea/variants/regular').units_in_stock, 4);
});

test('direct order creation requires a complete account before stock changes', async () => {
  for (const profile of [undefined, { name: '  ' }, { name: 'Owner', phone: '+15555550124' }]) {
    records.set('users/customer', profile);
    const response = await request(createOrder, { items: [oil('3L')], address: { name: 'Recipient' } });
    assert.equal(response.code, 400);
    assert.equal(response.data.code, 'profile_incomplete');
    assert.equal(records.get('stockBalances/mustardOil1L').quantity, 10);
  }
});

test('profile joins batch distinct owners and never infer the account from shipping', async () => {
  const { account, profilesForOrders, verifiedPhones } = require('../services/customerIdentity');
  const rows = [{ userId: 'customer', address: { name: 'Recipient' } }, { user_id: 'customer' }, { userId: 'missing' }];
  const profiles = await profilesForOrders({
    collection: db.collection,
    getAll: async (...args) => {
      assert.deepEqual(args.pop(), { fieldMask: ['name'] });
      assert.equal(args.length, 2);
      return args.map(ref => ({ id: ref.id, data: () => records.get(ref.path) }));
    },
  }, rows);
  const phones = await verifiedPhones({ getUsers: async () => ({
    users: [{ uid: 'customer', phoneNumber: '+15555550123' }],
  }) }, ['customer']);
  assert.equal(account(profiles.get('customer'), phones.get('customer')).name, 'Owner');
  assert.equal(account(profiles.get('missing')).name, 'Profile missing');
  assert.equal(account({ name: '   ' }).name, 'Profile incomplete');
  assert.equal(account({ name: 'Owner', phone: 'untrusted' }).phone, null);
  assert.equal(rows[0].address.name, 'Recipient');
});

test('missing profile returns mixed order history without borrowing delivery identity', async t => {
  const { auth } = require('../firebase/firebase-config');
  const { getCustomerWithOrders } = require('../controllers/adminController');
  const collection = db.collection;
  t.mock.method(auth, 'getUsers', async () => ({ users: [] }));
  t.mock.method(db, 'collection', name => name !== 'orders' ? collection(name) : {
    where: field => ({ get: async () => ({ docs: [{
      id: field, data: () => ({ [field]: 'missing', address: { name: 'Recipient' }, items: [] }),
    }] }) }),
  });
  const response = await request(getCustomerWithOrders, {}, { customerId: 'missing' });
  assert.equal(response.data.customer.profileStatus, 'missing');
  assert.equal(response.data.customer.name, 'Profile missing');
  assert.equal(response.data.orders.length, 2);
  assert.equal(response.data.orders[0].address.name, 'Recipient');
});

test('customer directory groups a retired UID only with a unique verified name and phone match', async t => {
  const { auth } = require('../firebase/firebase-config');
  const { getAllUsers } = require('../controllers/adminController');
  const profiles = [
    ['old', 'Same Name', '9123456789'],
    ['current', 'Same  Name', '+919123456789'],
    ['other', 'Different Name', '9123456789'],
    ['unknown', 'Same Name', '9123456789'],
  ];
  const collection = db.collection;
  t.mock.method(db, 'collection', name => name !== 'users' ? collection(name) : {
    get: async () => ({ docs: profiles.map(([id, name, phone]) => ({ id, data: () => ({ name, phone }) })) }),
  });
  const users = [{ uid: 'current', phoneNumber: '+919123456789' }];
  t.mock.method(auth, 'getUsers', async () => ({ users, notFound: [{ uid: 'old' }, { uid: 'other' }] }));
  async function list(view) {
    let result;
    await getAllUsers({ query: { view } }, { json: rows => { result = rows; } });
    return result;
  }
  const rows = await list('customers');
  assert.deepEqual(rows.map(row => row.id), ['current', 'other', 'unknown']);
  assert.deepEqual(rows[0].historicalProfileIds, ['old']);
  assert.equal(rows[1].phone, null);
  assert.equal((await list()).length, 4);
  users.push({ uid: 'unknown', phoneNumber: '+919123456789' });
  assert.equal((await list('customers')).length, 4);
});

test('Indian local aliases validate against the same verified account only', () => {
  const { account } = require('../services/customerIdentity');
  const verified = '+919123456789';
  for (const phone of ['9123456789', '+91 9123456789', '919123456789', '09123456789', 9123456789]) {
    const result = account({ name: 'Owner', phone }, verified);
    assert.equal(result.profileStatus, 'complete');
    assert.equal(result.phone, verified);
  }
  assert.equal(account({ name: 'Owner', phone: '9123456780' }, verified).profileStatus, 'incomplete');
});
