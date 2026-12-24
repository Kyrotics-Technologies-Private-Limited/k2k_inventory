const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');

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

const records = new Map();
const invoiceObjects = new Map();
let revision = 0;
let autoSeq = 0;
const clone = (v) => structuredClone(v);
const makeRef = (path) => ({ path, id: path.split('/').at(-1) });
const putRecord = (path, data) => records.set(path, { data: clone(data), version: ++revision });
const getRecord = (path) => clone(records.get(path)?.data);

const readRecord = (reference) => {
  const data = getRecord(reference.path);
  return { ref: reference, id: reference.id, exists: data !== undefined, data: () => clone(data) };
};

const db = {
  doc: (path) => {
    const r = makeRef(path);
    r.get = async () => readRecord(r);
    return r;
  },
  collection: (name) => ({
    doc: (id) => {
      const docId = id || `auto_${++autoSeq}`;
      const r = makeRef(`${name}/${docId}`);
      r.get = async () => readRecord(r);
      r.update = async patch => putRecord(r.path, { ...getRecord(r.path), ...patch });
      return r;
    },
  }),
  getAll: async (...refs) => refs.map(readRecord),
  async runTransaction(callback) {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const versions = new Map();
      const writes = new Map();
      const get = (reference) => {
        assert.equal(writes.size, 0, 'Firestore reads must precede all writes');
        versions.set(reference.path, records.get(reference.path)?.version ?? 0);
        return readRecord(reference);
      };
      const stage = (reference, data, kind) => {
        if (kind === 'update') assert.ok(records.has(reference.path), `Missing doc: ${reference.path}`);
        const base = kind === 'update' ? getRecord(reference.path) : null;
        writes.set(reference.path, { kind, data: kind === 'update' ? { ...base, ...clone(data) } : clone(data) });
      };
      const result = await callback({
        get: async (r) => get(r),
        getAll: async (...refs) => refs.map(get),
        set: (r, d) => stage(r, d, 'set'),
        update: (r, d) => stage(r, d, 'update'),
        create: (r, d) => stage(r, d, 'create'),
      });
      await new Promise((r) => setImmediate(r));
      if ([...versions].some(([p, ver]) => (records.get(p)?.version ?? 0) !== ver)) continue;
      for (const [p, entry] of writes) {
        if (entry.kind === 'create' && records.has(p)) {
          const err = new Error(`Document already exists: ${p}`);
          err.code = 6;
          throw err;
        }
      }
      for (const [p, entry] of writes) putRecord(p, entry.data);
      return result;
    }
    throw new Error('Transaction retries exhausted');
  },
};

const mockAuth = {
  verifyIdToken: async () => {
    throw new Error('No user token expected for internal service route');
  },
};

const adminPath = require.resolve('firebase-admin');
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: {
    firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => 'server-time' } }),
    auth: () => mockAuth,
  },
};
const firebasePath = require.resolve('../firebase/firebase-config');
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: {
    db,
    auth: mockAuth,
    bucket: { name:'k2k-testing-bucket', file:path=>({
      exists:async()=>[invoiceObjects.has(path)],
      save:async pdf=>invoiceObjects.set(path,pdf),
      download:async()=>[invoiceObjects.get(path)],
    }) },
    admin: {
      firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => 'server-time' } }),
      auth: () => mockAuth,
    },
    FieldValue: { serverTimestamp: () => 'server-time' },
  },
};

const {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signAssistedInternalRequest,
  verifyAssistedInternalRequest,
} = require('../services/assistedInternalAuth');
const { createInventoryAssistedPackedStockService } = require('../services/assistedPackedStockService');
const { mappings } = require('../services/warehouseVariantMapping');
const { availableOrderNumber } = require('../services/orderNumber');
const {
  computePricingSourceFingerprint,
  createAssistedOrderService,
} = require('../services/assistedOrderService');
const { recordedRevenueLines } = require('../services/invoicePdf');
const { adminUpdateOrderStatus, getOrGenerateInvoice } = require('../controllers/orderController');
const { FORBIDDEN_PLAIN_SECRETS } = require('../scripts/cloudRunEnv');

const packedStockService = createInventoryAssistedPackedStockService();

// The real Storefront version-2 quote contains immutable effective GST fields.
// Keep this mocked quote complete, rather than allowing an invalid snapshot.
function mockEffectiveTax(price, quantity) {
  const line = Math.round(price * quantity * 100) / 100;
  const taxable = Math.round(line / 1.05 * 100) / 100;
  return { effective_unit_price:price, effective_line_value:line,
    effective_taxable_line_value:taxable, effective_tax_amount:Math.round((line-taxable)*100)/100 };
}

function buildService({ total = 2290 } = {}) {
  return createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: ({ customerId, items }) => {
      const userData = getRecord(`users/${customerId}`);
      const seenV = new Set();
      const seenC = new Set();
      const variantEntries = [];
      const comboEntries = [];
      const enriched = items.map((item) => {
        if (item.itemType === 'combo') {
          const combo = getRecord(`combos/${item.comboId}`);
          if (!seenC.has(item.comboId)) {
            seenC.add(item.comboId);
            comboEntries.push({ comboId: item.comboId, data: combo });
          }
          return {
            itemType: 'combo',
            comboId: item.comboId,
            combo_id: item.comboId,
            quantity: item.quantity,
            comboName: combo.name,
            name: combo.name,
            unit_price: combo.pricing.comboPrice,
            original_price: combo.pricing.originalTotalPrice,
            gstPercentage: 5,
            componentsSnapshot: combo.items,
            tax_snapshot_version: 2,
            ...mockEffectiveTax(combo.pricing.comboPrice, item.quantity),
          };
        }
        const vPath = `products/${item.productId}/variants/${item.variantId}`;
        const v = getRecord(vPath);
        if (!seenV.has(vPath)) {
          seenV.add(vPath);
          variantEntries.push({ path: vPath, data: v });
        }
        return {
          itemType: 'product',
          productId: item.productId,
          product_id: item.productId,
          variantId: item.variantId,
          variant_id: item.variantId,
          quantity: item.quantity,
          productName: item.productId === 'ghee' ? 'A2 Cow Ghee' : 'Mustard Oil',
          name: item.productId === 'ghee' ? 'A2 Cow Ghee' : 'Mustard Oil',
          weight: v.weight,
          variant_name: v.weight,
          unit_price: v.price,
          original_price: v.originalPrice,
          gstPercentage: 5,
          tax_snapshot_version: 2,
          ...mockEffectiveTax(v.price, item.quantity),
        };
      });
      return {
        valid: true,
        customer: { id: customerId, name: userData.name, phone: userData.phone, email: userData.email },
        addressId: 'addr-1',
        address: { name: userData.name, phone: userData.phone, address: '12 College St', city: 'Kolkata', state: 'West Bengal', country: 'India', pincode: '700073' },
        items: enriched,
        pricingSnapshot: {
          version: 1,
          currency: 'INR',
          kpDiscountPercentage: 0,
          subtotal: total,
          originalSubtotal: total,
          kpDiscountAmount: 0,
          shipping: 0,
          total,
          totalPaise: total * 100,
          sourceFingerprint: computePricingSourceFingerprint({ userData, variantEntries, comboEntries }),
        },
      };
    },
    createPaymentLink: async ({ orderId }) => {
      const order = getRecord(`orders/${orderId}`);
      const intentId = order.paymentLink.intentId;
      const safeOrderSuffix = orderId.replace(/[^A-Za-z0-9]/g, '');
      const summary = {
        intentId,
        referenceId: intentId,
        providerLinkId: `plink_${safeOrderSuffix}`,
        shortUrl: `https://rzp.io/i/${safeOrderSuffix}`,
        expireBy: 1999999999,
        state: 'created',
        generationStatus: 'created',
        attemptCount: 1,
      };
      await db.runTransaction(async (tx) => {
        const o = await tx.get(db.doc(`orders/${orderId}`));
        const i = await tx.get(db.doc(`paymentIntents/${intentId}`));
        tx.update(i.ref, { providerLinkId: summary.providerLinkId, shortUrl: summary.shortUrl, linkState: 'created' });
        tx.update(o.ref, { paymentLink: { ...o.data().paymentLink, ...summary } });
      });
      return { reused: false, recovered: false, orderId, intentId, paymentLink: summary };
    },
    serverTimestamp: () => new Date('2026-12-18T09:00:00Z'),
  });
}

function seedWorld({ ghee250 = 12, mustardOil1L = 20 } = {}) {
  putRecord('users/cust-1', { name: 'Ramesh Sharma', phone: '+919876543210', email: 'cust@example.com' });
  putRecord('products/ghee', { name: 'A2 Cow Ghee', isActive: true });
  putRecord('products/oil', { name: 'Mustard Oil', isActive: true });
  for (const [path, warehouseStock] of mappings) {
    const weights = { '100': '100 mL', '250': '250 mL', '500': '500 mL', '1L': '1 L', '2L': '2 L', '3L': '3 L' };
    const prices = { '100': 250, '250': 550, '500': 1050, '1L': 320, '2L': 620, '3L': 900 };
    const vId = path.split('/').at(-1);
    putRecord(path, { warehouseStock, weight: weights[vId], price: prices[vId], originalPrice: prices[vId], gstPercentage: 5, units_in_stock: 99 });
  }
  putRecord('stockBalances/ghee100', { unit: 'bottles', quantity: 10 });
  putRecord('stockBalances/ghee250', { unit: 'bottles', quantity: ghee250 });
  putRecord('stockBalances/ghee500', { unit: 'bottles', quantity: 10 });
  putRecord('stockBalances/mustardOil1L', { unit: 'bottles', quantity: mustardOil1L });
  putRecord('combos/mixed', {
    name: 'Ghee & Oil Combo',
    status: 'active',
    units_in_stock: 99,
    pricing: { comboPrice: 820, originalTotalPrice: 950, gstPercentage: 5 },
    items: [
      { productId: 'ghee', variantId: '250', productName: 'A2 Cow Ghee', variantName: '250 mL', quantity: 1 },
      { productId: 'oil', variantId: '1L', productName: 'Mustard Oil', variantName: '1 L', quantity: 1 },
    ],
  });
}

beforeEach(() => {
  invoiceObjects.clear();
  records.clear();
  revision = 0;
  autoSeq = 0;
  seedWorld();
});

test('assistedInternalAuth verifies HMAC signatures, replay window, secret rotation, and forbids plain-env leakage', () => {
  assert.ok(FORBIDDEN_PLAIN_SECRETS.has('ASSISTED_INTERNAL_SECRET'));
  assert.ok(FORBIDDEN_PLAIN_SECRETS.has('ASSISTED_INTERNAL_SECRETS'));

  const body = {
    intentId: 'ast_1',
    providerLinkId: 'plink_1',
    payment: { id: 'pay_1', amount: 147000, currency: 'INR', status: 'captured' },
    captureVerified: true,
  };
  const nowMs = 1700000000000;
  const sig = signAssistedInternalRequest({ timestampMs: nowMs, orderId: 'ord_1', body, secret: 'sec_new' });

  // Unconfigured or placeholder secret fails closed 503
  assert.equal(verifyAssistedInternalRequest({ req: { headers: {} }, orderId: 'ord_1', env: {}, nowMs }).status, 503);
  assert.equal(
    verifyAssistedInternalRequest({ req: { headers: {} }, orderId: 'ord_1', env: { ASSISTED_INTERNAL_SECRET: 'placeholder_change_me' }, nowMs }).status,
    503
  );

  // Valid signature accepted (including rotation)
  const ok = verifyAssistedInternalRequest({
    req: { headers: { [TIMESTAMP_HEADER]: String(nowMs), [SIGNATURE_HEADER]: sig }, body },
    orderId: 'ord_1',
    env: { ASSISTED_INTERNAL_SECRETS: 'sec_old,sec_new' },
    nowMs: nowMs + 5000,
  });
  assert.equal(ok.ok, true);

  // Expired timestamp rejected 401
  assert.equal(
    verifyAssistedInternalRequest({
      req: { headers: { [TIMESTAMP_HEADER]: String(nowMs - 400000), [SIGNATURE_HEADER]: sig }, body },
      orderId: 'ord_1',
      env: { ASSISTED_INTERNAL_SECRET: 'sec_new' },
      nowMs,
    }).status,
    401
  );

  // Tampered amount rejected 401
  assert.equal(
    verifyAssistedInternalRequest({
      req: {
        headers: { [TIMESTAMP_HEADER]: String(nowMs), [SIGNATURE_HEADER]: sig },
        body: { ...body, payment: { ...body.payment, amount: 100 } },
      },
      orderId: 'ord_1',
      env: { ASSISTED_INTERNAL_SECRET: 'sec_new' },
      nowMs,
    }).status,
    401
  );
});

test('deductAssistedOrderOnVerifiedPayment reuses Phase 2A deduction, freezes combo recipes, preserves commercial lines & generates valid GST invoice', async () => {
  const svc = buildService({ total: 2290 });
  const reqId = 'req_phase2c_happy_01';
  const created = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer t',
    body: {
      requestId: reqId,
      customerId: 'cust-1',
      addressId: 'addr-1',
      items: [
        { productId: 'ghee', variantId: '250', quantity: 1 },
        { productId: 'oil', variantId: '2L', quantity: 1 }, // 2L oil -> 2 bottles
        { comboId: 'mixed', quantity: 2 }, // 2 ghee250 + 2 oil1L
      ],
    },
  });

  // Mutate combo composition after order creation
  putRecord('combos/mixed', {
    name: 'Mutated',
    status: 'active',
    pricing: { comboPrice: 9999 },
    items: [{ productId: 'ghee', variantId: '500', quantity: 10 }],
  });

  const payment = {
    id: 'pay_phase2c1',
    status: 'captured',
    amount: created.pricingSnapshot.totalPaise,
    currency: 'INR',
  };
  const ded = await svc.deductAssistedOrderOnVerifiedPayment({
    orderId: created.orderId,
    intentId: created.intentId,
    providerLinkId: created.paymentLink.providerLinkId,
    payment,
    captureVerified: true,
    actorId: 'webhook:payment_link.paid',
  });
  assert.equal(ded.ok, true);
  assert.equal(ded.replayed, false);
  assert.equal(ded.status, 'Placed');
  assert.equal(ded.stockDeductionStatus, 'deducted');
  // 1 + 2 = 3 ghee250 jars (12 -> 9); 2 + 2 = 4 oil1L bottles (20 -> 16)
  assert.equal(getRecord('stockBalances/ghee250').quantity, 9);
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 16);
  // Variant projections updated consistently for 1L, 2L, 3L aliases (no legacy units_in_stock writes)!
  assert.equal(getRecord('products/oil/variants/1L').inStock, true);
  assert.equal(getRecord('products/oil/variants/1L').stockStatus, 'in_stock');
  assert.deepEqual(getRecord('products/oil/variants/2L').warehouseStock, { item: 'mustardOil1L', bottles: 2 });
  assert.equal(getRecord('products/oil/variants/3L').stockStatus, 'in_stock');
  assert.equal(getRecord(`orders/${created.orderId}`).paymentLink.state, 'paid');

  // Duplicate webhook replay -> idempotent with zero second deduction
  const replay = await svc.deductAssistedOrderOnVerifiedPayment({
    orderId: created.orderId,
    intentId: created.intentId,
    providerLinkId: created.paymentLink.providerLinkId,
    payment,
    captureVerified: true,
    actorId: 'webhook:payment.captured',
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(getRecord('stockBalances/ghee250').quantity, 9);
  assert.equal(getRecord(`stockMovements/sale-${created.orderId}`).changes.length, 2);

  // Move paid/deducted order to Processing (like post-Shadowfax booking) -> Invoice preserves unexpanded combo line + GST breakdown!
  const storedOrder = getRecord(`orders/${created.orderId}`);
  putRecord(`orders/${created.orderId}`, { ...storedOrder, status: 'Processing', processingDate: '2026-12-18T10:00:00Z' });
  const processingOrder = getRecord(`orders/${created.orderId}`);
  assert.equal(processingOrder.items.length, 3); // Original 3 commercial lines, combos NOT expanded!
  assert.equal(processingOrder.items[2].itemType, 'combo');
  assert.equal(processingOrder.items[2].componentsSnapshot.length, 2);
  assert.equal(recordedRevenueLines(processingOrder).length, 3);

  const invRes = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, end(buf) { this.buf = buf; }, json(b) { this.body = b; return this; } };
  await getOrGenerateInvoice({ params: { orderId: created.orderId }, user: { uid: 'admin-1', isAdmin: true } }, invRes);
  assert.equal(invRes.statusCode, 200);
  assert.ok(Buffer.isBuffer(invRes.buf) && invRes.buf.length > 500);
  assert.equal(getRecord(`orders/${created.orderId}`).invoiceStatus,'issued');
});

test('deductAssistedOrderOnVerifiedPayment routes shortage to Payment Review and records reconciliation on cancellation/conflict without deducting stock', async () => {
  const svc = buildService({ total: 1370 });

  // 1. Legacy unreserved order: payment successful + insufficient stock -> Paid, Payment Review, stockDeductionStatus: review
  const reviewOrd = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer t',
    body: { requestId: 'req_review_2c_000001', customerId: 'cust-1', addressId: 'addr-1', items: [{ comboId: 'mixed', quantity: 2 }] },
  });
  // Simulate pre-Phase-4 unreserved order so shortage path is exercised directly
  putRecord(`orders/${reviewOrd.orderId}`, {
    ...getRecord(`orders/${reviewOrd.orderId}`),
    stockDeductionStatus: 'pending',
    stockReservation: undefined,
  });
  putRecord('stockBalances/mustardOil1L', { unit: 'bottles', quantity: 1 }); // Drop below required 2 before capture!
  const rev = await svc.deductAssistedOrderOnVerifiedPayment({
    orderId: reviewOrd.orderId,
    intentId: reviewOrd.intentId,
    providerLinkId: reviewOrd.paymentLink.providerLinkId,
    payment: { id: 'pay_rev1', status: 'captured', amount: reviewOrd.pricingSnapshot.totalPaise, currency: 'INR' },
    captureVerified: true,
  });
  assert.equal(rev.ok, false);
  assert.equal(rev.code, 'stock_review');
  assert.equal(rev.status, 'Payment Review');
  assert.equal(rev.stockDeductionStatus, 'review');
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 1); // Untouched
  assert.equal(getRecord('stockBalances/ghee250').quantity, 10); // Untouched from post-reservation state
  assert.equal(getRecord(`orders/${reviewOrd.orderId}`).payment_status, 'Paid');

  // Verify Payment Review order remains blocked from fulfillment & invoice
  const blockedRes = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await adminUpdateOrderStatus({ user: { uid: 'admin-1', isAdmin: true }, params: { orderId: reviewOrd.orderId }, body: { status: 'Processing' } }, blockedRes);
  assert.equal(blockedRes.statusCode, 409);

  // 2. Payment after cancellation (and expiry release) -> Reconciliation required, Cancelled preserved, zero deduction
  seedWorld({ ghee250: 12, mustardOil1L: 20 });
  const cancelOrd = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer t',
    body: { requestId: 'req_cancel_2c_000002', customerId: 'cust-1', addressId: 'addr-1', items: [{ comboId: 'mixed', quantity: 1 }] },
  });
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 19); // Held by reservation
  await svc.releaseAssistedOrderReservation({
    orderId: cancelOrd.orderId,
    intentId: cancelOrd.intentId,
    reason: 'payment_link_expired',
    paymentLinkState: 'expired',
  });
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 20); // Released cleanly
  // Releasing a second time is idempotent
  const replayRel = await svc.releaseAssistedOrderReservation({
    orderId: cancelOrd.orderId,
    intentId: cancelOrd.intentId,
    reason: 'payment_link_expired',
    paymentLinkState: 'expired',
  });
  assert.equal(replayRel.ok, true);
  assert.equal(replayRel.replayed, true);
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 20);
  putRecord(`orders/${cancelOrd.orderId}`, {
    ...getRecord(`orders/${cancelOrd.orderId}`),
    status: 'Cancelled',
    stockDeductionStatus: 'cancelled',
  });
  const afterCancel = await svc.deductAssistedOrderOnVerifiedPayment({
    orderId: cancelOrd.orderId,
    intentId: cancelOrd.intentId,
    providerLinkId: cancelOrd.paymentLink.providerLinkId,
    payment: { id: 'pay_aftercancel1', status: 'captured', amount: cancelOrd.pricingSnapshot.totalPaise, currency: 'INR' },
    captureVerified: true,
  });
  assert.equal(afterCancel.ok, false);
  assert.equal(afterCancel.code, 'payment_after_cancellation');
  assert.equal(afterCancel.reconciliationRequired, true);
  assert.equal(getRecord(`orders/${cancelOrd.orderId}`).status, 'Cancelled');
  assert.equal(getRecord(`orders/${cancelOrd.orderId}`).paymentReconciliation.reason, 'payment_after_cancellation');
  assert.equal(getRecord(`paymentIntents/${cancelOrd.intentId}`).status, 'reconciliation_required');
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 20);

  // 3. Conflicting second payment on already-deducted order -> Reconciliation required
  const paidOrd = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer t',
    body: { requestId: 'req_conf_2c_00000003', customerId: 'cust-1', addressId: 'addr-1', items: [{ comboId: 'mixed', quantity: 1 }] },
  });
  await svc.deductAssistedOrderOnVerifiedPayment({
    orderId: paidOrd.orderId,
    intentId: paidOrd.intentId,
    providerLinkId: paidOrd.paymentLink.providerLinkId,
    payment: { id: 'pay_first1', status: 'captured', amount: paidOrd.pricingSnapshot.totalPaise, currency: 'INR' },
    captureVerified: true,
  });
  const conflict = await svc.deductAssistedOrderOnVerifiedPayment({
    orderId: paidOrd.orderId,
    intentId: paidOrd.intentId,
    providerLinkId: paidOrd.paymentLink.providerLinkId,
    payment: { id: 'pay_second2', status: 'captured', amount: paidOrd.pricingSnapshot.totalPaise, currency: 'INR' },
    captureVerified: true,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'conflicting_payment');
  assert.equal(conflict.reconciliationRequired, true);
  assert.equal(getRecord(`orders/${paidOrd.orderId}`).razorpay_payment_id, 'pay_first1');
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 19);
});

test('Internal HTTP route /internal/assisted/:orderId/deduct-payment authenticates HMAC without Firebase JWT and rejects invalid signatures', async (t) => {
  const prevSecret = process.env.ASSISTED_INTERNAL_SECRET;
  process.env.ASSISTED_INTERNAL_SECRET = 'internal_route_secret_test';
  t.after(() => {
    if (prevSecret === undefined) delete process.env.ASSISTED_INTERNAL_SECRET;
    else process.env.ASSISTED_INTERNAL_SECRET = prevSecret;
  });

  const ocPath = require.resolve('../controllers/orderController');
  const priorOc = require.cache[ocPath];
  const psPath = require.resolve('../services/processingShipment');
  const priorPs = require.cache[psPath];
  let handlerCalled = 0;
  require.cache[ocPath] = {
    id: ocPath,
    filename: ocPath,
    loaded: true,
    exports: {
      ...priorOc.exports,
      internalDeductAssistedPayment: (_req, res) => {
        handlerCalled += 1;
        return res.status(200).json({ ok: true, deducted: true });
      },
    },
  };
  require.cache[psPath] = {
    id: psPath,
    filename: psPath,
    loaded: true,
    exports: { refreshTracking: () => {}, generateShippingLabel: () => {} },
  };
  delete require.cache[require.resolve('../routes/orderRoutes')];
  t.after(() => {
    if (priorOc) require.cache[ocPath] = priorOc; else delete require.cache[ocPath];
    if (priorPs) require.cache[psPath] = priorPs; else delete require.cache[psPath];
    delete require.cache[require.resolve('../routes/orderRoutes')];
  });

  const router = require('../routes/orderRoutes');
  const route = router.stack.find((l) => l.route?.path === '/internal/assisted/:orderId/deduct-payment')?.route;
  assert.ok(route);

  async function invoke(headers, body) {
    const req = { method: 'POST', params: { orderId: 'ord_int1' }, headers, body };
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    let idx = 0;
    const step = async () => {
      if (idx < route.stack.length) {
        const fn = route.stack[idx++].handle;
        let calledNext = false;
        await fn(req, res, async () => { calledNext = true; await step(); });
        if (!calledNext) return res;
      }
      return res;
    };
    return step();
  }

  const body = { intentId: 'ast_1', providerLinkId: 'plink_1', payment: { id: 'pay_1', amount: 82000, currency: 'INR', status: 'captured' }, captureVerified: true };
  assert.equal((await invoke({}, body)).statusCode, 401);

  const ts = Date.now();
  const sig = signAssistedInternalRequest({ timestampMs: ts, orderId: 'ord_int1', body, secret: 'internal_route_secret_test' });
  const pass = await invoke({ [TIMESTAMP_HEADER]: String(ts), [SIGNATURE_HEADER]: sig }, body);
  assert.equal(pass.statusCode, 200);
  assert.equal(handlerCalled, 1);
});
