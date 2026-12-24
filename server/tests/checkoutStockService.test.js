const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';

const { db } = require('../firebase/firebase-config');
process.env.WAREHOUSE_VARIANTS = JSON.stringify({
  ghee100: { productId: 'ghee', variantId: '100' },
  ghee250: { productId: 'ghee', variantId: '250' },
  ghee500: { productId: 'ghee', variantId: '500' },
  mustardOil1L: { productId: 'oil', variantId: '1L' },
  mustardOil2L: { productId: 'oil', variantId: '2L' },
  mustardOil3L: { productId: 'oil', variantId: '3L' },
});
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
    inStock: quantity > 0, price: 100,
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
  records.set('stockBalances/variant__tea__regular', {
    kind: 'packaged_variant', productId: 'tea', variantId: 'regular', unit: 'units', quantity: 4,
  });
  records.set('combos/mixed', {
    status: 'active', name: 'Mixed combo',
    items: [
      { productId: 'ghee', variantId: '250', quantity: 1 },
      { productId: 'oil', variantId: '2L', quantity: 1 },
      { productId: 'oil', variantId: '3L', quantity: 1 },
      { productId: 'tea', variantId: 'regular', quantity: 2 },
    ],
  });
});

test('production admin previews enforce status and delivered invoices require valid storage references', async t => {
  const appEnv = process.env.APP_ENV;
  const projectId = process.env.FIREBASE_PROJECT_ID;
  process.env.APP_ENV = 'production';
  process.env.FIREBASE_PROJECT_ID = 'univillage-503009';
  t.after(() => { process.env.APP_ENV = appEnv; process.env.FIREBASE_PROJECT_ID = projectId; });
  const { getOrGenerateInvoice } = require('../controllers/orderController');
  const params = { orderId: 'order_12345678' };
  const order = {
    created_at: '2026-12-15T10:00:00Z', invoiceUrl: 'legacy',
    items: [{ name: 'Ghee', quantity: 1, price: 100 }], total_amount: 100,
  };
  records.set('orders/' + params.orderId, order);
  for (const status of ['placed', 'pending', 'cancelled', 'returned', undefined]) {
    order.status = status;
    assert.equal((await request(getOrGenerateInvoice, {}, params)).code, 409);
  }
  for (const status of ['Processing', 'shipped', 'out for delivery']) {
    order.status = status;
    const headers = {};
    let pdf;
    await getOrGenerateInvoice({ params }, {
      setHeader(key, value) { headers[key] = value; },
      end(buffer) { pdf = buffer; },
    });
    assert.equal(headers['Content-Type'], 'application/pdf');
    assert.equal(headers['Cache-Control'], 'private, no-store');
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(order.invoiceUrl, 'legacy');
  }
  order.status = 'delivered';
  assert.equal((await request(getOrGenerateInvoice, {}, params)).code, 500);
  assert.equal(order.invoiceUrl, 'legacy');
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
  assert.match(order.data.orderNumber, /^UV\d{9}$/);
  assert.equal(records.get(`orders/${orderId}`).orderNumber, order.data.orderNumber);
  assert.equal(records.get(`orderNumbers/${order.data.orderNumber}`).orderId, orderId);
  const deduction = records.get(`orders/${orderId}`).stockDeduction;
  assert.deepEqual(deduction.warehouse, { ghee250: 1, mustardOil1L: 8, variant__tea__regular: 2 });
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 2);
  assert.equal(records.get('stockBalances/ghee250').quantity, 2);
  assert.equal(records.get('stockBalances/variant__tea__regular').quantity, 2);
  assert.equal(records.get('products/oil/variants/2L').units_in_stock, undefined);
  assert.equal(records.get('products/oil/variants/3L').units_in_stock, undefined);
  assert.equal(records.get('products/tea/variants/regular').units_in_stock, undefined);
  assert.equal(records.get('products/oil/variants/2L').inStock, true);
  assert.equal(records.get('products/oil/variants/3L').inStock, false);
  assert.equal(records.get('products/tea/variants/regular').inStock, true);
  assert.equal(records.get(`stockMovements/sale-${orderId}`).changes.length, 3);

  records.delete('combos/mixed');
  const cancellations = await Promise.all([
    request(cancelOrder, {}, { orderId }), request(cancelOrder, {}, { orderId }),
  ]);
  assert.deepEqual(cancellations.map(result => result.code), [200, 200]);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 10);
  assert.equal(records.get('stockBalances/ghee250').quantity, 3);
  assert.equal(records.get('stockBalances/variant__tea__regular').quantity, 4);
  assert.equal(records.get('products/oil/variants/3L').inStock, true);
  assert.equal(records.get(`stockMovements/saleReversal-${orderId}`).changes.length, 3);
  records.set('stockBalances/ghee250', { quantity: 0 });
  assert.deepEqual(
    await getComboAvailability([{ status: 'active', items: [{ productId: 'ghee', variantId: '250', quantity: 1 }, { productId: 'tea', variantId: 'regular', quantity: 1 }] }]),
    [0],
  );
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
  assert.equal(records.get('stockBalances/variant__tea__regular').quantity, 3);
  assert.equal(records.get('products/tea/variants/regular').units_in_stock, undefined);
  for (let retry = 0; retry < 2; retry++) {
    const result = await request(adminUpdateOrderStatus, { status: 'Returned' }, { orderId });
    assert.equal(result.code, 200);
  }
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 10);
  assert.equal(records.get('stockBalances/variant__tea__regular').quantity, 4);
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

test('Inventory customer tracking checks ownership before forwarding', async t => {
  const { trackOrder } = require('../controllers/orderController');
  const get = t.mock.method(require('axios'), 'get', async () => ({ data: { refresh: 'failed', status: 'picked' } }));
  records.set('orders/internal', { userId: 'owner' });
  const req = { params: { orderId: 'internal' }, user: { uid: 'other' }, headers: { authorization: 'Bearer mock' } };
  const run = () => trackOrder(req, {
    status(code) { this.code = code; return this; },
    json(data) { return { code: this.code || 200, ...data }; },
  });
  assert.equal((await run()).code, 404);
  assert.equal(get.mock.callCount(), 0);
  req.user.uid = 'owner';
  assert.equal((await run()).refresh, 'failed');
  assert.equal(get.mock.callCount(), 1);
});

test('Processing delegates once to the storefront and never commits a status on a rejection', async t => {
  const axios = require('axios');
  const req = {
    params: { orderId: 'internal' }, headers: { authorization: 'Bearer mock' },
    body: { status: 'Processing', deliveryCity: 'Kolkata', tracking_number: 'ignore' },
  };
  const response = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
  records.set('orders/internal', { status: 'Placed' });
  const post = t.mock.method(axios, 'post', async () => {
    throw { response: { status: 422, data: { message: 'Booking rejected' } } };
  });
  await adminUpdateOrderStatus(req, response);
  assert.equal(response.code, 422);
  assert.equal(records.get('orders/internal').status, 'Placed');
  const [url, payload, config] = post.mock.calls[0].arguments;
  assert.match(url, /\/api\/logistics\/orders\/internal\/process-shipment$/);
  assert.deepEqual(payload, { deliveryCity: 'Kolkata' });
  assert.equal(config.headers.Authorization, 'Bearer mock');
  assert.equal(config.maxRedirects, 0);
  const processingDate = new Date('2027-01-10T02:00:00Z');
  post.mock.mockImplementation(async () => {
    // Simulate the Storefront-owned transaction; Inventory must not overwrite it.
    records.set('orders/internal', { status: 'Processing', processingDate, shipmentBooking: { state: 'booked' },
      logistics: { awb_number: 'SF123', carrier: 'Shadowfax' } });
    return { data: { awb: 'SF123', existing: false } };
  });
  await adminUpdateOrderStatus(req, response);
  assert.equal(response.body.awb, 'SF123');
  assert.equal(post.mock.callCount(), 2);
  assert.equal(records.get('orders/internal').processingDate, processingDate);
  assert.equal(records.get('orders/internal').shippedDate, undefined);
});

test('Processing falls back to manual processing in testing when Storefront/Shadowfax is unavailable, but fails closed in production', async t => {
  const axios = require('axios');
  const originalEnv = process.env.APP_ENV;
  t.after(() => { process.env.APP_ENV = originalEnv; });

  const makeReq = (orderId) => ({
    params: { orderId }, headers: { authorization: 'Bearer mock' },
    body: { status: 'Processing', deliveryCity: 'Kolkata' },
  });
  const makeRes = () => ({
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  });

  t.mock.method(axios, 'post', async () => {
    throw { response: { status: 503, data: { message: 'Delivery availability check is temporarily unavailable.' } } };
  });

  process.env.APP_ENV = 'production';
  records.set('orders/prod-outage', { status: 'Placed' });
  const prodRes = makeRes();
  await adminUpdateOrderStatus(makeReq('prod-outage'), prodRes);
  assert.equal(prodRes.code, 503);
  assert.equal(records.get('orders/prod-outage').status, 'Placed');

  process.env.APP_ENV = 'testing';
  records.set('orders/test-outage', { status: 'Placed' });
  const testRes = makeRes();
  await adminUpdateOrderStatus(makeReq('test-outage'), testRes);
  assert.equal(testRes.code, 200);
  assert.equal(records.get('orders/test-outage').status, 'Processing');
  assert.ok(records.get('orders/test-outage').processingDate);

  // Carrier stages remain blocked after processing fallback.
  const shippedRes = makeRes();
  await adminUpdateOrderStatus({ params: { orderId: 'test-outage' }, headers: {}, body: { status: 'Shipped' } }, shippedRes);
  assert.equal(shippedRes.code, 409);
});

test('Shadowfax carrier stages are rejected atomically for every reliable ownership signal', async () => {
  const evidence = [
    { carrier: 'Shadowfax' },
    { logistics: { carrier: 'shadowfax' } },
    { shipmentBooking: { state: 'pending' } },
    { shipmentBooking: { state: 'rejected' } },
    { shipmentBooking: { state: 'booked' } },
    { logistics: { milestone_sources: { shippedDate: 'shadowfax' } } },
    { tracking_number: 'MOCK', customer_track_url: 'https://tracker.shadowfax.in/#/track/MOCK/Fwd/token' },
  ];
  for (const entry of evidence) {
    const order = { status: 'Processing', processingDate: new Date('2027-01-10T02:00:00Z'), ...entry };
    records.set('orders/managed', order);
    for (const status of ['Shipped', 'Out for Delivery', 'Delivered']) {
      const result = await request(adminUpdateOrderStatus, { status }, { orderId: 'managed' });
      assert.equal(result.code, 409);
      assert.match(result.data.message, /managed automatically by Shadowfax/);
      assert.equal(records.get('orders/managed'), order, 'No status or timestamps may be written');
    }
  }
});

test('generic tracking and explicit non-Shadowfax orders keep manual status and restock behavior', async () => {
  for (const carrier of [undefined, 'Other courier']) {
    records.set('orders/manual', { status: 'Processing', tracking_number: 'SF123', carrier, items: [], restocked: false });
    const shipped = await request(adminUpdateOrderStatus, { status: 'Shipped' }, { orderId: 'manual' });
    assert.equal(shipped.code, 200);
    assert.ok(records.get('orders/manual').shippedDate);
    const ofd = await request(adminUpdateOrderStatus, { status: 'Out for Delivery' }, { orderId: 'manual' });
    assert.equal(ofd.code, 200);
    assert.equal(ofd.data.timestampField, 'outForDeliveryDate');
    assert.ok(records.get('orders/manual').outForDeliveryDate);
    const returned = await request(adminUpdateOrderStatus, { status: 'Returned' }, { orderId: 'manual' });
    assert.equal(returned.code, 200);
    assert.equal(records.get('orders/manual').status, 'Returned');
  }
});

test('Shadowfax return and cancellation continue existing restock safeguards', async () => {
  records.set('orders/return', { status: 'Returning', carrier: 'Shadowfax', shipmentBooking: { state: 'booked' },
    logistics: { status: 'rto_d' }, items: [], restocked: false });
  const returned = await request(adminUpdateOrderStatus, { status: 'Returned' }, { orderId: 'return' });
  assert.equal(returned.code, 200);
  assert.equal(records.get('orders/return').status, 'Returned');
  assert.equal(records.get('orders/return').restocked, true);
  records.set('orders/cancel', { status: 'Processing', carrier: 'Shadowfax', shipmentBooking: { state: 'booked' },
    logistics: { status: 'new' }, items: [] });
  assert.equal((await request(adminUpdateOrderStatus, { status: 'Cancelled' }, { orderId: 'cancel' })).code, 409);
  assert.equal(records.get('orders/cancel').status, 'Processing');
});

test('active legacy and booked shipments cannot rewind, cancel or return to stock', async () => {
  for (const booking of [undefined, { state: 'booked' }]) {
    const order = { userId: 'customer', status: 'Shipped', carrier: 'Shadowfax', shipmentBooking: booking,
      logistics: { awb_number: 'MOCK', status: 'in_transit' }, items: [oil('3L')] };
    records.set('orders/active', order);
    assert.equal((await request(cancelOrder, {}, { orderId: 'active' })).code, 409);
    for (const status of ['Placed', 'Cancelled', 'Returned', 'Processing']) {
      assert.equal((await request(adminUpdateOrderStatus, { status }, { orderId: 'active' })).code, 409);
    }
    assert.equal(records.get('orders/active'), order);
    assert.equal(records.get('stockBalances/mustardOil1L').quantity, 10);
  }
});

test('invoice number uses the saved order date for Firestore Timestamp, ISO and IST midnight', () => {
  const { Timestamp } = require('firebase-admin/firestore');
  const { formatInvoiceNumber } = require('../services/invoicePdf');
  const iso = '2024-03-31T20:00:00Z';
  assert.equal(formatInvoiceNumber('ORDER123', Timestamp.fromDate(new Date(iso))), '2404CORDER123');
  assert.equal(formatInvoiceNumber('ORDER123', iso), '2404CORDER123');
  assert.throws(() => formatInvoiceNumber('ORDER123', undefined), /original order date/);
});

test('Admin detail and delegated tracking serialize persisted milestones and provenance without a database write', async t => {
  const { auth } = require('../firebase/firebase-config');
  const { adminGetOrderById } = require('../controllers/orderController');
  const { refreshTracking } = require('../services/processingShipment');
  const axios = require('axios');
  t.mock.method(auth, 'getUsers', async () => ({ users: [] }));
  const createdAt = new Date('2027-01-10T01:00:00Z');
  const processingDate = new Date('2027-01-10T02:00:00Z');
  const shippedDate = new Date('2027-01-10T03:00:00Z');
  const outForDeliveryDate = { _seconds: Date.parse('2027-01-11T04:00:00Z') / 1000 };
  const deliveredDate = new Date('2027-01-11T05:00:00Z');
  const milestone_sources = { shippedDate: 'shadowfax', outForDeliveryDate: 'shadowfax', deliveredDate: 'shadowfax' };
  const order = { userId: 'customer', status: 'Delivered', createdAt, processingDate, shippedDate, outForDeliveryDate, deliveredDate,
    logistics: { awb_number: 'MOCK', picked_at: shippedDate, milestone_sources }, items: [] };
  records.set('orders/internal', order);
  const detail = await request(adminGetOrderById, {}, { orderId: 'internal' });
  assert.equal(detail.code, 200);
  const expected = { createdAt: createdAt.toISOString(), processingDate: processingDate.toISOString(),
    shippedDate: shippedDate.toISOString(), outForDeliveryDate: '2027-01-11T04:00:00.000Z', deliveredDate: deliveredDate.toISOString() };
  for (const [key, value] of Object.entries(expected)) assert.equal(detail.data[key], value);
  assert.equal(detail.data.created_at, expected.createdAt);
  assert.equal(detail.data.logistics.picked_at, expected.shippedDate);
  assert.deepEqual(detail.data.logistics.milestone_sources, milestone_sources);
  const get = t.mock.method(axios, 'get', async () => ({ data: {
    order_id: 'internal', tracking_number: 'MOCK', refresh: 'cooldown', ...order,
  } }));
  let body;
  await refreshTracking({ params: { orderId: 'internal' }, headers: { authorization: 'Bearer mock' } }, { json: value => { body = value; } });
  for (const [key, value] of Object.entries(expected)) assert.equal(body[key], value);
  assert.deepEqual(body.logistics.milestone_sources, milestone_sources);
  assert.equal(get.mock.callCount(), 1);
  assert.equal(records.get('orders/internal'), order);
});

test('order number collisions skip existing reservations', async () => {
  const { availableOrderNumber } = require('../services/orderNumber');
  records.set('orderNumbers/UV123456789', { orderId: 'existing' });
  const candidates = [123456789, 987654321];
  const ref = await availableOrderNumber(db, { get: read }, () => candidates.shift());
  assert.equal(ref.id, 'UV987654321');
  assert.equal(records.get('orderNumbers/UV123456789').orderId, 'existing');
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

test('verifiedPhones isolates malformed auth records without dropping valid users in the batch', async () => {
  const { verifiedPhones } = require('../services/customerIdentity');
  const phones = await verifiedPhones({
    async getUsers(identifiers) {
      if (identifiers.some(({ uid }) => uid === 'bad')) {
        throw Object.assign(new Error('INTERNAL ASSERT FAILED: Invalid user info response'), {
          code: 'auth/internal-error',
        });
      }
      return {
        users: identifiers
          .filter(({ uid }) => uid !== 'missing')
          .map(({ uid }) => ({ uid, phoneNumber: uid === 'u1' ? '+919111111111' : '+919222222222' })),
        notFound: identifiers.filter(({ uid }) => uid === 'missing'),
      };
    },
  }, ['u1', 'bad', 'u2', 'missing', 'u1']);

  assert.equal(phones.get('u1'), '+919111111111');
  assert.equal(phones.get('u2'), '+919222222222');
  assert.equal(phones.get('missing'), null);
  assert.equal(phones.has('bad'), false);
});
