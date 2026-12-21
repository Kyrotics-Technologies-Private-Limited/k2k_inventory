const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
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

const records = new Map();
let autoSeq = 0;
const clone = (v) => structuredClone(v);
const putRecord = (path, data) => records.set(path, clone(data));
const getRecord = (path) => clone(records.get(path));

function makeRef(path) {
  return {
    path,
    id: path.split('/').at(-1),
    get: async () => ({
      ref: makeRef(path),
      id: path.split('/').at(-1),
      exists: records.has(path),
      data: () => getRecord(path),
    }),
  };
}

function makeQuery(prefix, filters = []) {
  return {
    where: (field, op, value) => makeQuery(prefix, [...filters, { field, op, value }]),
    get: async () => {
      const docs = [];
      for (const [p, v] of records.entries()) {
        if (!p.startsWith(`${prefix}/`) || p.slice(prefix.length + 1).includes('/')) continue;
        const ok = filters.every((f) => f.op === '==' && v && v[f.field] === f.value);
        if (ok) {
          docs.push({ id: p.split('/').at(-1), ref: makeRef(p), exists: true, data: () => clone(v) });
        }
      }
      return { docs };
    },
  };
}

const db = {
  doc: (path) => makeRef(path),
  collection: (name) => ({
    doc: (id) => makeRef(`${name}/${id || `auto_${++autoSeq}`}`),
    where: (field, op, value) => makeQuery(name, [{ field, op, value }]),
    add: async (data) => {
      const id = `addr_auto_${++autoSeq}`;
      putRecord(`${name}/${id}`, data);
      return { id, path: `${name}/${id}` };
    },
    get: () => makeQuery(name).get(),
  }),
  getAll: async (...refs) => Promise.all(refs.map((r) => r.get())),
  async runTransaction(fn) {
    const writes = [];
    const tx = {
      get: async (r) => r.get(),
      getAll: async (...refs) => Promise.all(refs.map((r) => r.get())),
      set: (r, d) => writes.push(() => putRecord(r.path, d)),
      update: (r, d) => writes.push(() => putRecord(r.path, { ...(getRecord(r.path) || {}), ...d })),
      create: (r, d) => writes.push(() => putRecord(r.path, d)),
    };
    const res = await fn(tx);
    for (const w of writes) w();
    return res;
  },
};

const mockAuth = {
  getUsers: async (list) => ({
    users: list.map((u) => {
      const rec = getRecord(`users/${u.uid}`);
      return rec ? { uid: u.uid, phoneNumber: '+919876543210', email: rec.email || 'cust@example.com' } : null;
    }).filter(Boolean),
    notFound: [],
  }),
  getUser: async (uid) => ({ uid, phoneNumber: '+919876543210', email: 'cust@example.com', disabled: false }),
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
    bucket: {},
    admin: {
      firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => 'server-time' } }),
      auth: () => mockAuth,
    },
    FieldValue: { serverTimestamp: () => 'server-time' },
  },
};

const { createInventoryAssistedPackedStockService } = require('../services/assistedPackedStockService');
const { mappings } = require('../services/warehouseVariantMapping');
const { availableOrderNumber } = require('../services/orderNumber');
const {
  applySpecialDiscount,
  computePricingSourceFingerprint,
  createAssistedOrderService,
  deterministicIntentId,
} = require('../services/assistedOrderService');
const { getCustomerAddresses, createCustomerAddress } = require('../controllers/adminController');
const { adminGetOrderById, adminCheckAssistedServiceability } = require('../controllers/orderController');
const { checkPincodeServiceabilityOnStorefront } = require('../services/processingShipment');

const packedStockService = createInventoryAssistedPackedStockService();

test('special discounts recalculate GST-inclusive totals and reconcile to the exact payable paise', () => {
  const quote = {
    pricingSnapshot: {
      subtotal: 2840.5,
      originalSubtotal: 2990,
      kpDiscountAmount: 149.5,
      shipping: 0,
      totalTaxableAmount: 2536.16,
      totalTaxAmount: 304.34,
      taxRegime: 'inter_state',
      igstAmount: 304.34,
      total: 2840.5,
      totalPaise: 284050,
    },
  };
  const discounted = applySpecialDiscount(quote, {
    type: 'percentage',
    value: 5,
    reason: 'Customer service adjustment',
  });
  const pricing = discounted.pricingSnapshot;

  assert.equal(pricing.specialDiscountAmount, 142.03);
  assert.equal(pricing.subtotal, 2698.47);
  assert.equal(pricing.total, 2698.47);
  assert.equal(pricing.totalPaise, 269847);
  assert.equal(pricing.totalTaxableAmount + pricing.totalTaxAmount, pricing.subtotal);
  assert.equal(pricing.igstAmount, pricing.totalTaxAmount);
  assert.equal(pricing.cgstAmount, 0);
  assert.equal(pricing.sgstAmount, 0);

  assert.throws(
    () => applySpecialDiscount(quote, { type: 'percentage', value: 101, reason: 'Invalid' }),
    /cannot exceed 100%/
  );
  assert.throws(
    () => applySpecialDiscount(quote, { type: 'fixed', value: 10 }),
    /reason/
  );
  assert.throws(
    () => applySpecialDiscount(quote, { value: 10, reason: 'Missing type' }),
    /percentage or fixed/
  );
  assert.throws(
    () => applySpecialDiscount(quote, { type: 'fixed', value: 3000, reason: 'Too large' }),
    /cannot exceed the subtotal/
  );
});

beforeEach(() => {
  records.clear();
  autoSeq = 0;
  putRecord('users/cust-1', {
    name: 'Ramesh Sharma',
    phone: '+919876543210',
    email: 'ramesh@example.com',
    isMember: true,
    membershipType: 'Gold',
    membershipEnd: new Date(Date.now() + 86400_000).toISOString(),
    discountPercentage: 10,
    uvm: 'UVM-000104821',
  });
  putRecord('addresses/addr-1', {
    userId: 'cust-1',
    name: 'Ramesh Sharma',
    phone: '+919876543210',
    appartment: 'Flat 4B',
    address: '12 College Street',
    city: 'Kolkata',
    state: 'West Bengal',
    country: 'India',
    pincode: '700073',
  });
  putRecord('products/ghee', { name: 'A2 Cow Ghee', isActive: true, images: { main: '/img/ghee.png' } });
  putRecord('products/oil', { name: 'Wood-Pressed Mustard Oil', isActive: true, images: { main: '/img/oil.png' } });
  for (const [path, warehouseStock] of mappings) {
    const weights = { '100': '100 mL', '250': '250 mL', '500': '500 mL', '1L': '1 L', '2L': '2 L', '3L': '3 L' };
    const prices = { '100': 250, '250': 550, '500': 1050, '1L': 320, '2L': 620, '3L': 900 };
    const vId = path.split('/').at(-1);
    putRecord(path, { warehouseStock, weight: weights[vId], price: prices[vId], originalPrice: prices[vId], gstPercentage: 5, units_in_stock: 10 });
  }
  putRecord('stockBalances/ghee100', { unit: 'bottles', quantity: 10 });
  putRecord('stockBalances/ghee250', { unit: 'bottles', quantity: 12 });
  putRecord('stockBalances/ghee500', { unit: 'bottles', quantity: 0 });
  putRecord('stockBalances/mustardOil1L', { unit: 'bottles', quantity: 5 });
  putRecord('combos/mixed', {
    name: 'Ghee & Oil Combo',
    status: 'active',
    images: { main: '/img/combo.png' },
    pricing: { comboPrice: 820, kpMemberPrice: 760, originalTotalPrice: 950, gstPercentage: 5 },
    items: [
      { productId: 'ghee', variantId: '250', productName: 'A2 Cow Ghee', variantName: '250 mL', quantity: 1 },
      { productId: 'oil', variantId: '1L', productName: 'Wood-Pressed Mustard Oil', variantName: '1 L', quantity: 1 },
    ],
  });
});

test('assisted order persists the discounted payable paise used to generate the Razorpay link', async () => {
  const item = { itemType: 'product', productId: 'oil', variantId: '1L', quantity: 1 };
  const userData = getRecord('users/cust-1');
  const variantPath = 'products/oil/variants/1L';
  const sourceFingerprint = computePricingSourceFingerprint({
    userData,
    variantEntries: [{ path: variantPath, data: getRecord(variantPath) }],
    comboEntries: [],
  });
  let linkAmountPaise = null;
  const svc = createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: async () => ({
      valid: true,
      customer: { id: 'cust-1', name: 'Ramesh Sharma', phone: '+919876543210' },
      addressId: 'addr-1',
      address: { id: 'addr-1', ...getRecord('addresses/addr-1') },
      items: [{ ...item, unit_price: 320, effective_unit_price: 320 }],
      pricingSnapshot: {
        subtotal: 320,
        originalSubtotal: 320,
        kpDiscountAmount: 0,
        shipping: 0,
        totalTaxableAmount: 304.76,
        totalTaxAmount: 15.24,
        taxRegime: 'intra_state',
        cgstAmount: 7.62,
        sgstAmount: 7.62,
        igstAmount: 0,
        total: 320,
        totalPaise: 32000,
        sourceFingerprint,
      },
    }),
    createPaymentLink: async ({ orderId }) => {
      linkAmountPaise = getRecord(`paymentIntents/${deterministicIntentId(orderId)}`).amountPaise;
      return {};
    },
    serverTimestamp: () => 'server-time',
  });

  const order = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer test',
    body: {
      requestId: 'astreq_special_discount',
      customerId: 'cust-1',
      addressId: 'addr-1',
      items: [item],
      specialDiscount: { type: 'percentage', value: 10, reason: 'Customer service adjustment' },
    },
  });

  assert.equal(order.pricingSnapshot.total, 288);
  assert.equal(order.pricingSnapshot.totalPaise, 28800);
  assert.equal(linkAmountPaise, 28800);
  assert.equal(getRecord(`orders/${order.orderId}`).total_amount, 288);
});

test('getAssistedCatalog reports packed-stock availability including 2L/3L oil multipliers and max buildable combos', async () => {
  const svc = createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: async () => ({}),
    createPaymentLink: async () => ({}),
    warehouseMappings: mappings,
    serverTimestamp: () => 'server-time',
  });

  const catalog = await svc.getAssistedCatalog();
  assert.equal(catalog.products.length, 2);
  const oil = catalog.products.find((p) => p.id === 'oil');
  const oil1L = oil.variants.find((v) => v.id === '1L');
  const oil2L = oil.variants.find((v) => v.id === '2L');
  const oil3L = oil.variants.find((v) => v.id === '3L');
  // 5 shared 1L bottles -> 5x 1L, 2x 2L, 1x 3L!
  assert.equal(oil1L.availableUnits, 5);
  assert.equal(oil2L.availableUnits, 2);
  assert.equal(oil3L.availableUnits, 1);

  const combo = catalog.combos.find((c) => c.id === 'mixed');
  assert.equal(combo.supported, true);
  assert.equal(combo.maxBuildableUnits, 5); // min(12 ghee250, 5 oil1L)
  assert.deepEqual(combo.physicalDemandPerUnit, { ghee250: 1, mustardOil1L: 1 });
});

test('quoteAssistedOrderPreview combines Storefront pricing with read-only packed-stock validation (no stock mutation)', async () => {
  const svc = createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: async ({ items }) => ({
      valid: true,
      items,
      pricingSnapshot: { total: 1470, totalPaise: 147000, taxRegime: 'intra_state', cgstAmount: 35, sgstAmount: 35, igstAmount: 0 },
    }),
    createPaymentLink: async () => ({}),
    serverTimestamp: () => 'server-time',
  });

  const okQuote = await svc.quoteAssistedOrderPreview({
    authorization: 'Bearer t',
    body: { customerId: 'cust-1', addressId: 'addr-1', items: [{ productId: 'oil', variantId: '2L', quantity: 1 }, { comboId: 'mixed', quantity: 2 }] },
  });
  assert.equal(okQuote.availability.ok, true);
  assert.deepEqual(okQuote.packedDemandSnapshot.physicalDemand, { mustardOil1L: 4, ghee250: 2 });
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 5);

  const shortQuote = await svc.quoteAssistedOrderPreview({
    authorization: 'Bearer t',
    body: { customerId: 'cust-1', addressId: 'addr-1', items: [{ productId: 'oil', variantId: '3L', quantity: 1 }, { comboId: 'mixed', quantity: 3 }] },
  });
  assert.equal(shortQuote.availability.ok, false);
  assert.equal(shortQuote.availability.shortages[0].item, 'mustardOil1L');
  assert.equal(shortQuote.availability.shortages[0].required, 6);
  assert.equal(shortQuote.availability.shortages[0].available, 5);
});

test('getCustomerAddresses & createCustomerAddress validate inputs, return membership summary, and save Storefront-compatible addresses', async () => {
  const resGet = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await getCustomerAddresses({ params: { customerId: 'cust-1' }, user: { isAdmin: true } }, resGet);
  assert.equal(resGet.statusCode, 200);
  assert.equal(resGet.body.customer.membership.active, true);
  assert.equal(resGet.body.addresses.length, 1);

  const resBad = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await createCustomerAddress({ params: { customerId: 'cust-1' }, body: { name: 'R', phone: '123', address: 'X', city: 'Kolkata', state: 'West Bengal', pincode: '000000' }, user: { uid: 'admin-1' } }, resBad);
  assert.equal(resBad.statusCode, 400);

  const resOk = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await createCustomerAddress({
    params: { customerId: 'cust-1' },
    body: {
      name: 'Ramesh Work',
      phone: '9830011220',
      appartment: 'Suite 5',
      address: 'Plot 24 Salt Lake',
      landmark: 'Near Sector V Metro',
      city: 'Kolkata',
      state: 'West Bengal',
      pincode: '700091',
    },
    user: { uid: 'admin-1' },
  }, resOk);
  assert.equal(resOk.statusCode, 201);
  assert.equal(resOk.body.phone, '+919830011220');
  assert.equal(resOk.body.landmark, 'Near Sector V Metro');
  assert.equal(resOk.body.pincode, '700091');
  assert.equal(resOk.body.userId, 'cust-1');
});

test('applySpecialDiscount validates inputs, recomputes GST proportionally on items, and differentiates request hashes', () => {
  const { applySpecialDiscount, computeAssistedRequestHash } = require('../services/assistedOrderService');

  const baseQuote = {
    customer: { id: 'cust-1', name: 'Chandan' },
    items: [
      { itemType: 'product', productId: 'ghee', variantId: '500', quantity: 2, unit_price: 850, gstPercentage: 5, effective_line_value: 1615 },
      { itemType: 'combo', comboId: 'pantry', quantity: 1, unit_price: 1290, gstPercentage: 12, effective_line_value: 1225.5 },
    ],
    pricingSnapshot: {
      originalSubtotal: 2990,
      kpDiscountPercentage: 5,
      kpDiscountAmount: 149.5,
      subtotal: 2840.5,
      shipping: 0,
      taxRegime: 'inter_state',
      totalTaxableAmount: 2632.39,
      totalTaxAmount: 208.11,
      igstAmount: 208.11,
      cgstAmount: 0,
      sgstAmount: 0,
      total: 2840.5,
      totalPaise: 284050,
    },
  };

  const discounted = applySpecialDiscount(baseQuote, { type: 'percentage', value: 10, reason: 'VIP Order' });
  assert.equal(discounted.pricingSnapshot.specialDiscountApplied, true);
  assert.equal(discounted.pricingSnapshot.specialDiscountAmount, 284.05);
  assert.equal(discounted.pricingSnapshot.subtotal, 2556.45);
  assert.equal(discounted.pricingSnapshot.total, 2556.45);
  assert.equal(discounted.pricingSnapshot.totalPaise, 255645);
  const itemSum = Math.round(discounted.items.reduce((s, it) => s + it.effective_line_value, 0) * 100) / 100;
  assert.equal(itemSum, 2556.45);

  const hashA = computeAssistedRequestHash({ customerId: 'cust-1', cleanItems: baseQuote.items, addressId: 'a1' });
  const hashB = computeAssistedRequestHash({
    customerId: 'cust-1',
    cleanItems: baseQuote.items,
    addressId: 'a1',
    specialDiscount: { type: 'percentage', value: 10, reason: 'VIP Order' },
  });
  assert.notEqual(hashA, hashB);

  assert.throws(() => applySpecialDiscount(baseQuote, { type: 'fixed', value: 2840.5, reason: 'Full waive' }), /positive amount payable/);
  assert.throws(() => applySpecialDiscount(baseQuote, { type: 'fixed', value: 3000, reason: 'Too large' }), /cannot exceed the subtotal/);
  assert.throws(() => applySpecialDiscount(baseQuote, { type: 'percentage', value: 10, reason: '' }), /reason/i);
});

test('notifyAssistedPaymentLinkSms, checkAssistedPaymentStatus, adminGetOrderById, and serviceability bridge enrich assisted details', async (t) => {
  const origGet = axios.get;
  t.after(() => { axios.get = origGet; });
  axios.get = async (url, cfg) => {
    assert.match(url, /\/api\/logistics\/serviceability$/);
    assert.equal(cfg.params.pincode, '700073');
    return { data: { results: [{ pincode: '700073', isServiceable: true, services: ['customer_delivery'] }] } };
  };

  const svcRes = { headers: {}, statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await adminCheckAssistedServiceability({ query: { pincode: '700073' } }, svcRes);
  assert.equal(svcRes.statusCode, 200);
  assert.equal(svcRes.body.serviceable, true);
  await assert.rejects(() => checkPincodeServiceabilityOnStorefront('000123'), /6-digit Indian pincode/);

  putRecord('orders/ord_det_1', {
    orderNumber: 'UV202612088',
    orderSource: 'admin_assisted',
    orderChannel: 'online',
    status: 'Placed',
    payment_status: 'Paid',
    stockDeductionStatus: 'deducted',
    userId: 'cust-1',
    total_amount: 820,
    items: [{ itemType: 'combo', comboId: 'mixed', name: 'Ghee & Oil Combo', quantity: 1, unit_price: 820 }],
    paymentLink: { intentId: 'ast_det_1', providerLinkId: 'plink_det1', shortUrl: 'https://rzp.io/i/det1', state: 'paid' },
  });
  putRecord('paymentIntents/ast_det_1', {
    status: 'paid',
    providerLinkId: 'plink_det1',
    razorpayPaymentId: 'pay_det1',
    paidAt: '2026-12-18T12:00:00Z',
  });

  const detRes = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await adminGetOrderById({ params: { orderId: 'ord_det_1' } }, detRes);
  assert.equal(detRes.statusCode, 200);
  assert.equal(detRes.body.razorpay_payment_id, 'pay_det1');
  assert.equal(detRes.body.paymentCompletedAt, '2026-12-18T12:00:00Z');
  assert.equal(detRes.body.paymentLink.shortUrl, 'https://rzp.io/i/det1');

  const svc = createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: async () => ({}),
    createPaymentLink: async () => ({}),
    notifySms: async (orderId) => ({ sent: true, orderId, medium: 'sms' }),
    checkPaymentStatus: async () => ({ synced: true, status: 'fulfilled' }),
    serverTimestamp: () => 'server-time',
  });
  const smsOut = await svc.notifyAssistedPaymentLinkSms({ orderId: 'ord_det_1', authorization: 'Bearer t' });
  assert.equal(smsOut.sent, true);
  assert.equal(smsOut.order.orderId, 'ord_det_1');
  const chkOut = await svc.checkAssistedPaymentStatus({ orderId: 'ord_det_1', authorization: 'Bearer t' });
  assert.equal(chkOut.syncResult.status, 'fulfilled');
  assert.equal(chkOut.order.razorpay_payment_id, 'pay_det1');
});

test('quoteAssistedOrderPreview falls back to Firestore pricing and 2-3 days serviceability in testing on 503', async (t) => {
  const originalEnv = process.env.APP_ENV;
  process.env.APP_ENV = 'testing';
  t.after(() => { process.env.APP_ENV = originalEnv; });

  putRecord('users/cust-fb', { name: 'Test User', phone: '+919876543210', isMember: false });
  putRecord('addresses/addr-fb', {
    userId: 'cust-fb',
    name: 'Test User',
    phone: '9876543210',
    address: '2/48 Sahid Nagar',
    city: 'Kolkata',
    state: 'West Bengal',
    pincode: '700001',
  });
  putRecord('products/p-fb', { name: 'Desi Ghee' });
  putRecord('products/p-fb/variants/v-fb', { name: '500 g', price: 907, gstPercentage: 5 });
  putRecord('stockBalances/ghee500', { quantity: 10 });

  const svc = createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: async () => {
      const err = new Error('Unable to verify delivery pincode serviceability right now.');
      err.statusCode = 503;
      throw err;
    },
    createPaymentLink: async () => ({}),
    serverTimestamp: () => 'server-time',
  });

  const preview = await svc.quoteAssistedOrderPreview({
    authorization: 'Bearer t',
    body: {
      customerId: 'cust-fb',
      addressId: 'addr-fb',
      items: [{ itemType: 'product', productId: 'p-fb', variantId: 'v-fb', quantity: 1 }],
    },
  });

  assert.equal(preview.valid, true);
  assert.equal(preview.pricingSnapshot.total, 907);
  assert.equal(preview.pricingSnapshot.totalPaise, 90700);
  assert.equal(preview.pricingSnapshot.taxRegime, 'intra_state');
  assert.equal(preview.serviceability.serviceable, true);
  assert.equal(preview.serviceability.pincode, '700001');
  assert.equal(preview.serviceability.testingFallback, true);
});
