const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const axios = require('axios');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';
const VALID_MAPPING = {
  ghee100: { productId: 'ghee', variantId: '100' },
  ghee250: { productId: 'ghee', variantId: '250' },
  ghee500: { productId: 'ghee', variantId: '500' },
  mustardOil1L: { productId: 'oil', variantId: '1L' },
  mustardOil2L: { productId: 'oil', variantId: '2L' },
  mustardOil3L: { productId: 'oil', variantId: '3L' },
};
process.env.WAREHOUSE_VARIANTS = JSON.stringify(VALID_MAPPING);

const { db } = require('../firebase/firebase-config');
const records = new Map();
let tail = Promise.resolve();
const clone = value => structuredClone(value);

function ref(docPath) {
  return { path: docPath, id: docPath.split('/').at(-1), get: async () => read(ref(docPath)) };
}
function read(reference) {
  const data = records.get(reference.path);
  return { ref: reference, id: reference.id, exists: data !== undefined, data: () => clone(data) };
}

db.doc = ref;
db.getAll = async (...refs) => refs.map(read);
db.collection = name => ({
  doc: id => ref(`${name}/${id}`),
  get: async () => ({
    docs: [...records.keys()].filter(p => p.startsWith(`${name}/`)).map(p => ({
      id: p.split('/').at(-1), data: () => clone(records.get(p)),
    })),
  }),
});
db.runTransaction = callback => {
  const result = tail.then(async () => {
    const writes = new Map();
    const response = await callback({
      get: async reference => read(reference),
      getAll: db.getAll,
      set: (reference, data) => writes.set(reference.path, clone(data)),
      update: (reference, data) => {
        assert.ok(records.has(reference.path), `${reference.path} must exist`);
        writes.set(reference.path, { ...clone(records.get(reference.path)), ...clone(data) });
      },
      create: (reference, data) => {
        assert.ok(!records.has(reference.path), `${reference.path} must be unique`);
        writes.set(reference.path, clone(data));
      },
    });
    for (const [p, data] of writes) records.set(p, data);
    return response;
  });
  tail = result.catch(() => {});
  return result;
};

const {
  parseWarehouseVariants,
  canonicalWarehouseVariantsJson,
  assertWarehouseVariantsMatch,
} = require('../services/warehouseVariantMapping');
const { buildCloudRunEnv } = require('../scripts/cloudRunEnv');
const {
  createOrder,
  cancelOrder,
  adminUpdateOrderStatus,
  getOrGenerateInvoice,
} = require('../controllers/orderController');
const { restoreOrderStock } = require('../services/checkoutStockService');
const { createInventoryAssistedPackedStockService } = require('../services/assistedPackedStockService');

const assistedService = createInventoryAssistedPackedStockService();

function reqRes(body = {}, params = {}, user = { uid: 'customer', claims: { phone_number: '+15555550123' } }) {
  const res = {
    code: 200,
    data: undefined,
    headers: {},
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    end(buf) { this.body = buf; },
  };
  return {
    req: { user, body, params, headers: { authorization: 'Bearer admin-token' } },
    res,
  };
}

beforeEach(() => {
  records.clear();
  records.set('users/customer', { name: 'Customer', phone: '+15555550123' });
  records.set('stockBalances/ghee100', { unit: 'bottles', quantity: 10 });
  records.set('stockBalances/ghee250', { unit: 'bottles', quantity: 12 });
  records.set('stockBalances/ghee500', { unit: 'bottles', quantity: 10 });
  records.set('stockBalances/mustardOil1L', { unit: 'bottles', quantity: 20 });
  for (const [productId, variantId, units] of [
    ['ghee', '100', 10], ['ghee', '250', 12], ['ghee', '500', 10],
    ['oil', '1L', 20], ['oil', '2L', 10], ['oil', '3L', 6],
  ]) {
    records.set(`products/${productId}/variants/${variantId}`, { units_in_stock: units, inStock: true, price: 300 });
  }
  records.set('combos/mixed', {
    status: 'active',
    units_in_stock: 99,
    items: [{ productId: 'ghee', variantId: '250', quantity: 1 }, { productId: 'oil', variantId: '1L', quantity: 1 }],
  });
});

// ---------------------------------------------------------------------------
// Blocker 1: Warehouse mapping validation and environment/deploy isolation
// ---------------------------------------------------------------------------

test('parseWarehouseVariants validates 1L/2L/3L oil multipliers and rejects missing/invalid/conflicting mappings', () => {
  const { mappings } = parseWarehouseVariants(JSON.stringify(VALID_MAPPING), { required: true });
  assert.deepEqual(mappings.get('products/oil/variants/1L'), { item: 'mustardOil1L', bottles: 1 });
  assert.deepEqual(mappings.get('products/oil/variants/2L'), { item: 'mustardOil1L', bottles: 2 });
  assert.deepEqual(mappings.get('products/oil/variants/3L'), { item: 'mustardOil1L', bottles: 3 });

  assert.throws(() => parseWarehouseVariants(undefined, { required: true }), /required/);
  assert.throws(() => parseWarehouseVariants('   ', { required: false }), /cannot be empty/);
  assert.throws(() => parseWarehouseVariants('{bad-json', { required: true }), /valid JSON/);
  assert.throws(() => parseWarehouseVariants([], { required: true }), /JSON object/);
  assert.throws(() => parseWarehouseVariants({ ...VALID_MAPPING, mustardOil3L: undefined }, { required: true }), /Invalid warehouse mapping/);

  const extraKey = { ...VALID_MAPPING, extra: { productId: 'x', variantId: 'y' } };
  delete extraKey.ghee100;
  assert.throws(() => parseWarehouseVariants(extraKey, { required: true }), /six packages/);

  assert.throws(() => parseWarehouseVariants({
    ...VALID_MAPPING,
    ghee100: { productId: 'ghee', variantId: '100', bottles: 9 },
  }, { required: true }), /Invalid warehouse mapping entry/);

  assert.throws(() => parseWarehouseVariants({
    ...VALID_MAPPING,
    ghee100: { productId: 'ghee', variantId: 'bad/id' },
  }, { required: true }), /Invalid warehouse mapping/);

  assert.throws(() => parseWarehouseVariants({
    ...VALID_MAPPING,
    ghee250: { productId: 'ghee', variantId: '100' },
  }, { required: true }), /unique/);

  assert.throws(() => parseWarehouseVariants({
    ...VALID_MAPPING,
    mustardOil3L: { productId: 'otherOil', variantId: '3L' },
  }, { required: true }), /same product/);

  assert.throws(() => parseWarehouseVariants({
    ...VALID_MAPPING,
    ghee100: { productId: 'oil', variantId: 'g100' },
  }, { required: true }), /distinct products/);
});

test('assertWarehouseVariantsMatch normalizes key order and rejects cross-backend mismatches', () => {
  const reordered = JSON.stringify({
    mustardOil3L: VALID_MAPPING.mustardOil3L,
    mustardOil2L: VALID_MAPPING.mustardOil2L,
    mustardOil1L: VALID_MAPPING.mustardOil1L,
    ghee500: VALID_MAPPING.ghee500,
    ghee250: VALID_MAPPING.ghee250,
    ghee100: VALID_MAPPING.ghee100,
  });
  assert.equal(
    assertWarehouseVariantsMatch(JSON.stringify(VALID_MAPPING), reordered),
    canonicalWarehouseVariantsJson(VALID_MAPPING)
  );
  assert.throws(() => assertWarehouseVariantsMatch(VALID_MAPPING, {
    ...VALID_MAPPING,
    ghee100: { productId: 'ghee', variantId: 'different' },
  }), /do not match/);
});

test('buildCloudRunEnv isolates testing and production and requires WAREHOUSE_VARIANTS', () => {
  const testingFlags = buildCloudRunEnv('testing');
  assert.equal(testingFlags['--update-env-vars'].APP_ENV, 'testing');
  assert.equal(testingFlags['--update-env-vars'].FIREBASE_PROJECT_ID, 'univillage-testing-a640c');
  assert.ok(testingFlags['--update-env-vars'].WAREHOUSE_VARIANTS);

  const dir = mkdtempSync(path.join(tmpdir(), 'inv-cloudrun-env-'));
  try {
    writeFileSync(path.join(dir, '.env.testing'), `APP_ENV=testing\nFIREBASE_PROJECT_ID=univillage-testing-a640c\nWAREHOUSE_VARIANTS=${JSON.stringify(VALID_MAPPING)}\n`);
    writeFileSync(path.join(dir, '.env.production'), 'APP_ENV=production\nFIREBASE_PROJECT_ID=univillage-503009\nFRONTEND_URL=https://admin.example.test\n');
    // Production MUST NOT borrow WAREHOUSE_VARIANTS from .env.testing or processEnv unless explicitly provided.
    assert.throws(() => buildCloudRunEnv('production', { serverDir: dir, processEnv: {} }), /WAREHOUSE_VARIANTS is required/);

    const prodMapping = {
      ghee100: { productId: 'prodGhee', variantId: 'p100' },
      ghee250: { productId: 'prodGhee', variantId: 'p250' },
      ghee500: { productId: 'prodGhee', variantId: 'p500' },
      mustardOil1L: { productId: 'prodOil', variantId: 'p1L' },
      mustardOil2L: { productId: 'prodOil', variantId: 'p2L' },
      mustardOil3L: { productId: 'prodOil', variantId: 'p3L' },
    };
    writeFileSync(path.join(dir, '.env.production'), `APP_ENV=production\nFIREBASE_PROJECT_ID=univillage-503009\nFRONTEND_URL=https://admin.example.test\nWAREHOUSE_VARIANTS=${JSON.stringify(prodMapping)}\n`);
    const prodFlags = buildCloudRunEnv('production', { serverDir: dir, processEnv: {} });
    assert.equal(prodFlags['--update-env-vars'].FIREBASE_PROJECT_ID, 'univillage-503009');
    assert.equal(prodFlags['--update-env-vars'].WAREHOUSE_VARIANTS, JSON.stringify(prodMapping));
    assert.throws(() => buildCloudRunEnv('production', {
      serverDir: dir,
      processEnv: {},
      peerWarehouseVariants: JSON.stringify(VALID_MAPPING),
    }), /do not match/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Blocker 2: Unpaid & Payment Review cancellation + fulfillment guards
// ---------------------------------------------------------------------------

async function seedAssistedOrder(orderId, {
  status = 'Awaiting Payment',
  stockDeductionStatus = 'pending',
  payment_status = 'Pending',
  providerLinkId = 'plink_test123',
  linkState,
  deduct = false,
} = {}) {
  const items = [{ productId: 'ghee', variantId: '250', quantity: 1 }, { comboId: 'mixed', quantity: 2 }];
  const snapshot = await db.runTransaction(tx => assistedService.resolveRequirements(tx, items));
  const intentId = `intent_${orderId}`;
  records.set(`orders/${orderId}`, {
    orderSource: 'admin_assisted',
    orderChannel: 'online',
    orderNumber: `UV${orderId}`,
    userId: 'customer',
    status,
    payment_status,
    total_amount: 900,
    items,
    packedDemandSnapshot: snapshot,
    stockDeductionStatus,
    paymentLink: { intentId, ...(providerLinkId ? { providerLinkId } : {}), ...(linkState ? { state: linkState } : {}) },
  });
  records.set(`paymentIntents/${intentId}`, {
    type: 'order',
    source: 'admin_assisted',
    provider: 'razorpay_payment_link',
    orderId,
    userId: 'customer',
    status: 'created',
    ...(providerLinkId ? { providerLinkId } : {}),
    amountPaise: 90000,
    currency: 'INR',
    packedDemandHash: snapshot.compositionHash,
  });
  if (deduct) {
    const res = await db.runTransaction(tx => assistedService.deductAssistedPackedStock(tx, ref(`orders/${orderId}`), {
      intentId,
      providerLinkId,
      captureVerified: true,
      payment: { id: `pay_${orderId}`, status: 'captured', amount: 90000, currency: 'INR' },
    }));
    assert.equal(res.ok, true);
  }
  return { intentId, providerLinkId };
}

test('unpaid and Payment Review assisted orders cannot enter fulfillment or generate invoices', async t => {
  const post = t.mock.method(axios, 'post', async () => { throw new Error('must not call storefront'); });
  await seedAssistedOrder('unpaid1', { status: 'Awaiting Payment', stockDeductionStatus: 'pending', payment_status: 'Pending' });
  await seedAssistedOrder('review1', { status: 'Payment Review', stockDeductionStatus: 'review', payment_status: 'Paid' });

  for (const orderId of ['unpaid1', 'review1']) {
    for (const status of ['Placed', 'Processing', 'Shipped', 'Out for Delivery', 'Delivered', 'Returned']) {
      const { req, res } = reqRes({ status }, { orderId });
      await adminUpdateOrderStatus(req, res);
      assert.equal(res.code, 409, `${orderId} -> ${status} must fail closed`);
    }
    const inv = reqRes({}, { orderId });
    await getOrGenerateInvoice(inv.req, inv.res);
    assert.equal(inv.res.code, 409);
    const custCancel = reqRes({}, { orderId });
    await cancelOrder(custCancel.req, custCancel.res);
    assert.equal(custCancel.res.code, 409);
  }
  assert.equal(post.mock.callCount(), 0);
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 20);
});

test('cancelling Awaiting Payment cancels live payment link first, skips stock restoration, and blocks late payment capture', async t => {
  const { intentId, providerLinkId } = await seedAssistedOrder('unpaidCancel');
  const post = t.mock.method(axios, 'post', async (url, payload) => {
    assert.match(url, /\/api\/orders\/unpaidCancel\/cancel-payment-link$/);
    assert.deepEqual(payload, { providerLinkId });
    return { data: { cancelled: true, state: 'cancelled' } };
  });

  const { req, res } = reqRes({ status: 'Cancelled' }, { orderId: 'unpaidCancel' });
  await adminUpdateOrderStatus(req, res);
  assert.equal(res.code, 200);
  assert.equal(post.mock.callCount(), 1);

  const order = records.get('orders/unpaidCancel');
  assert.equal(order.status, 'Cancelled');
  assert.equal(order.stockDeductionStatus, 'cancelled');
  assert.equal(order.restocked, undefined);
  assert.equal(order.paymentLink.state, 'cancelled');
  assert.equal(records.get(`paymentIntents/${intentId}`).status, 'cancelled');
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 20);
  assert.equal(records.get('stockMovements/saleReversal-unpaidCancel'), undefined);

  // Idempotent retry does not re-call Storefront or mutate stock.
  const retry = reqRes({ status: 'Cancelled' }, { orderId: 'unpaidCancel' });
  await adminUpdateOrderStatus(retry.req, retry.res);
  assert.equal(retry.res.code, 200);
  assert.equal(post.mock.callCount(), 1);

  // A delayed Razorpay capture after cancellation must never deduct stock.
  const lateCapture = await db.runTransaction(tx => assistedService.deductAssistedPackedStock(tx, ref('orders/unpaidCancel'), {
    intentId,
    providerLinkId,
    captureVerified: true,
    payment: { id: 'pay_late123', status: 'captured', amount: 90000, currency: 'INR' },
  }));
  assert.deepEqual(lateCapture, { ok: false, code: 'order_not_eligible' });
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);
});

test('payment-link cancellation failure or already-paid conflict aborts unpaid cancellation cleanly', async t => {
  await seedAssistedOrder('conflict1');
  const post = t.mock.method(axios, 'post', async () => {
    throw { response: { status: 409, data: { message: 'Payment link already paid.' } } };
  });
  const conflictCall = reqRes({ status: 'Cancelled' }, { orderId: 'conflict1' });
  await adminUpdateOrderStatus(conflictCall.req, conflictCall.res);
  assert.equal(conflictCall.res.code, 409);
  assert.equal(records.get('orders/conflict1').status, 'Awaiting Payment');

  post.mock.mockImplementation(async () => { throw new Error('ECONNREFUSED'); });
  const outageCall = reqRes({ status: 'Cancelled' }, { orderId: 'conflict1' });
  await adminUpdateOrderStatus(outageCall.req, outageCall.res);
  assert.equal(outageCall.res.code, 503);
  assert.equal(records.get('orders/conflict1').status, 'Awaiting Payment');
});

test('cancelling Payment Review preserves Paid evidence and never restores stock', async () => {
  await seedAssistedOrder('reviewCancel', { status: 'Payment Review', stockDeductionStatus: 'review', payment_status: 'Paid' });
  const { req, res } = reqRes({ status: 'Cancelled' }, { orderId: 'reviewCancel' });
  await adminUpdateOrderStatus(req, res);
  assert.equal(res.code, 200);
  const order = records.get('orders/reviewCancel');
  assert.equal(order.status, 'Cancelled');
  assert.equal(order.payment_status, 'Paid');
  assert.equal(order.stockDeductionStatus, 'review');
  assert.equal(order.restocked, undefined);
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);
  assert.equal(records.get('stockMovements/saleReversal-reviewCancel'), undefined);
});

test('deducted assisted order restores stock exactly once on cancellation and restoreOrderStock refuses unpaid/review orders', async () => {
  await seedAssistedOrder('deductedCancel', { deduct: true });
  assert.equal(records.get('stockBalances/ghee250').quantity, 9);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 18);

  const first = reqRes({ status: 'Cancelled' }, { orderId: 'deductedCancel' });
  await adminUpdateOrderStatus(first.req, first.res);
  assert.equal(first.res.code, 200);
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 20);
  assert.equal(records.get('orders/deductedCancel').restocked, true);
  assert.equal(records.get('stockMovements/saleReversal-deductedCancel').changes.length, 2);

  const second = reqRes({ status: 'Cancelled' }, { orderId: 'deductedCancel' });
  await adminUpdateOrderStatus(second.req, second.res);
  assert.equal(second.res.code, 200);
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);

  // Defense-in-depth on direct restoreOrderStock call.
  await seedAssistedOrder('directGuard', { status: 'Awaiting Payment', stockDeductionStatus: 'pending' });
  const restored = await db.runTransaction(tx => restoreOrderStock(
    tx, ref('orders/directGuard'), records.get('orders/directGuard'), 'admin'
  ));
  assert.equal(restored, false);
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);
});

test('regular non-assisted order checkout and cancellation preserve existing stock behavior', async () => {
  const placed = reqRes({ items: [{ productId: 'oil', variantId: '3L', quantity: 1 }], total_amount: 300 });
  await createOrder(placed.req, placed.res);
  assert.equal(placed.res.code, 201);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 17);

  const cancelled = reqRes({}, { orderId: placed.res.data.orderId });
  await cancelOrder(cancelled.req, cancelled.res);
  assert.equal(cancelled.res.code, 200);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 20);
});
