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
  await controller({ user: { uid: 'customer' }, body, params }, response);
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
