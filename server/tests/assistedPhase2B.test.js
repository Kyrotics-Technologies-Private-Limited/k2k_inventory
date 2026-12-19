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

// Isolated optimistic transactional DB double (mirrors assistedPackedStockService.test.js)
const records = new Map();
let revision = 0;
let autoSeq = 0;
const clone = (v) => structuredClone(v);
const makeRef = (path) => ({ path, id: path.split('/').at(-1) });
const putRecord = (path, data) => records.set(path, { data: clone(data), version: ++revision });
const getRecord = (path) => clone(records.get(path)?.data);

const db = {
  doc: makeRef,
  collection: (name) => ({
    doc: (id) => {
      const docId = id || `auto_${++autoSeq}`;
      const r = makeRef(`${name}/${docId}`);
      r.get = async () => readRecord(r);
      return r;
    },
    get: async () => ({
      docs: [...records.entries()]
        .filter(([p]) => p.startsWith(`${name}/`) && p.slice(name.length + 1).indexOf('/') === -1)
        .map(([p, entry]) => ({ id: p.split('/').at(-1), data: () => clone(entry.data) })),
    }),
    orderBy: () => ({
      get: async () => ({
        docs: [...records.entries()]
          .filter(([p]) => p.startsWith(`${name}/`) && p.slice(name.length + 1).indexOf('/') === -1)
          .map(([p, entry]) => ({ id: p.split('/').at(-1), data: () => clone(entry.data) })),
      }),
    }),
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
        if (kind === 'update') assert.ok(records.has(reference.path), `Missing doc for update: ${reference.path}`);
        const base = kind === 'update' ? getRecord(reference.path) : null;
        writes.set(reference.path, {
          kind,
          data: kind === 'update' ? { ...base, ...clone(data) } : clone(data),
        });
      };
      const tx = {
        get: async (reference) => get(reference),
        getAll: async (...references) => references.map(get),
        set: (reference, data) => stage(reference, data, 'set'),
        update: (reference, data) => stage(reference, data, 'update'),
        create: (reference, data) => stage(reference, data, 'create'),
      };
      const result = await callback(tx);
      await new Promise((r) => setImmediate(r));
      if ([...versions].some(([p, ver]) => (records.get(p)?.version ?? 0) !== ver)) {
        continue;
      }
      for (const [p, entry] of writes) {
        if (entry.kind === 'create' && records.has(p)) {
          const dupErr = new Error(`Document already exists: ${p}`);
          dupErr.code = 6;
          throw dupErr;
        }
      }
      for (const [p, entry] of writes) putRecord(p, entry.data);
      return result;
    }
    throw new Error('Transaction retries exhausted');
  },
};

db.doc = (path) => {
  const r = makeRef(path);
  r.get = async () => readRecord(r);
  return r;
};

function readRecord(reference) {
  const data = getRecord(reference.path);
  return { ref: reference, id: reference.id, exists: data !== undefined, data: () => clone(data) };
}

const mockAuth = {
  users: new Map([
    ['cust-1', { uid: 'cust-1', phoneNumber: '+919876543210', email: 'cust1@example.com' }],
    ['cust-member', { uid: 'cust-member', phoneNumber: '+919811122233', email: 'member@example.com' }],
  ]),
  getUsers: async (list) => {
    const users = [];
    const notFound = [];
    for (const { uid } of list) {
      if (mockAuth.users.has(uid)) users.push(mockAuth.users.get(uid));
      else notFound.push({ uid });
    }
    return { users, notFound };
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
  AssistedOrderError,
  computePricingSourceFingerprint,
  createAssistedOrderService,
} = require('../services/assistedOrderService');
const {
  requestAssistedOrderQuote,
  generateAssistedPaymentLinkOnStorefront,
  StorefrontBridgeError,
} = require('../services/processingShipment');
const {
  adminUpdateOrderStatus,
  adminRecordOfflineOrderPayment,
  adminGetAssistedOrderById,
  getOrGenerateInvoice,
} = require('../controllers/orderController');

const packedStockService = createInventoryAssistedPackedStockService();

function buildBridgeMocks() {
  const state = {
    quoteCalls: [],
    linkCalls: [],
    razorpayCreateCount: 0,
    nextQuoteError: null,
    nextLinkImpl: null,
    unserviceablePins: new Set(['999999']),
    linksByRef: new Map(),
  };

  function quoteOrder(payload) {
    state.quoteCalls.push(clone(payload));
    if (state.nextQuoteError) {
      const err = state.nextQuoteError;
      state.nextQuoteError = null;
      throw err;
    }
    const { customerId, items, addressId, address, couponCode } = payload;
    if (couponCode) throw new AssistedOrderError(400, 'unsupported_coupon', 'Coupons are not supported.');
    const userData = getRecord(`users/${customerId}`);
    const authUser = mockAuth.users.get(customerId);
    if (!userData || !authUser) throw new AssistedOrderError(404, 'customer_not_found', 'Customer not found.');

    let resolvedAddrId = null;
    let resolvedAddr;
    if (addressId) {
      const saved = getRecord(`addresses/${addressId}`);
      if (!saved) throw new AssistedOrderError(404, 'address_not_found', 'Address not found.');
      if (saved.userId !== customerId) throw new AssistedOrderError(403, 'address_not_owned', 'Address belongs to another user.');
      resolvedAddrId = addressId;
      resolvedAddr = { ...saved, postal_code: saved.pincode, street: saved.address };
    } else {
      if (!address || !/^[1-9]\d{5}$/.test(String(address.pincode || ''))) {
        throw new AssistedOrderError(400, 'invalid_address', 'Invalid pincode.');
      }
      resolvedAddr = { ...address, postal_code: address.pincode, street: address.address, country: 'India' };
    }

    if (state.unserviceablePins.has(resolvedAddr.pincode)) {
      throw new AssistedOrderError(422, 'pincode_unserviceable', 'Pincode is unserviceable.');
    }

    const isMember = Boolean(userData.isMember && new Date(userData.membershipEnd) > new Date());
    const kpPct = isMember ? Number(userData.discountPercentage || 0) : 0;
    const variantEntries = [];
    const comboEntries = [];
    const seenV = new Set();
    const seenC = new Set();

    let subtotal = 0;
    let originalSubtotal = 0;
    const enrichedItems = items.map((item) => {
      if (item.itemType === 'combo') {
        const combo = getRecord(`combos/${item.comboId}`);
        if (!combo) throw new AssistedOrderError(404, 'combo_unavailable', 'Combo missing.');
        if (!seenC.has(item.comboId)) {
          seenC.add(item.comboId);
          comboEntries.push({ comboId: item.comboId, data: combo });
        }
        const unit = combo.pricing.comboPrice;
        const orig = combo.pricing.originalTotalPrice || unit;
        const eff = kpPct > 0 ? (combo.pricing.kpMemberPrice ?? unit * (1 - kpPct / 100)) : unit;
        subtotal += eff * item.quantity;
        originalSubtotal += orig * item.quantity;
        return {
          itemType: 'combo',
          comboId: item.comboId,
          combo_id: item.comboId,
          quantity: item.quantity,
          comboName: combo.name,
          name: combo.name,
          unit_price: unit,
          original_price: orig,
          memberPrice: combo.pricing.kpMemberPrice ?? null,
          effective_unit_price: eff,
          effective_line_value: Math.round(eff * item.quantity * 100) / 100,
          gstPercentage: combo.pricing.gstPercentage ?? 5,
          componentsSnapshot: combo.items,
          tax_snapshot_version: 2,
        };
      }
      const vPath = `products/${item.productId}/variants/${item.variantId}`;
      const variant = getRecord(vPath);
      const product = getRecord(`products/${item.productId}`);
      if (!variant || !product) throw new AssistedOrderError(404, 'variant_unavailable', 'Variant missing.');
      if (!seenV.has(vPath)) {
        seenV.add(vPath);
        variantEntries.push({ path: vPath, data: variant });
      }
      const unit = variant.price;
      const orig = variant.originalPrice ?? unit;
      const eff = kpPct > 0 ? (variant.memberPrice ?? orig * (1 - kpPct / 100)) : unit;
      subtotal += eff * item.quantity;
      originalSubtotal += orig * item.quantity;
      return {
        itemType: 'product',
        productId: item.productId,
        product_id: item.productId,
        variantId: item.variantId,
        variant_id: item.variantId,
        quantity: item.quantity,
        productName: product.name,
        name: product.name,
        weight: variant.weight,
        variant_name: variant.weight,
        unit_price: unit,
        original_price: orig,
        memberPrice: variant.memberPrice ?? null,
        effective_unit_price: eff,
        effective_line_value: Math.round(eff * item.quantity * 100) / 100,
        gstPercentage: variant.gstPercentage ?? 5,
        tax_snapshot_version: 2,
      };
    });

    const total = Math.round(subtotal);
    const totalPaise = total * 100;
    const sourceFingerprint = computePricingSourceFingerprint({ userData, variantEntries, comboEntries });

    return {
      valid: true,
      customer: { id: customerId, name: userData.name, phone: authUser.phoneNumber, email: authUser.email },
      addressId: resolvedAddrId,
      address: resolvedAddr,
      items: enrichedItems,
      pricingSnapshot: {
        version: 1,
        currency: 'INR',
        kpDiscountPercentage: kpPct,
        subtotal: Math.round(subtotal),
        originalSubtotal: Math.round(originalSubtotal),
        kpDiscountAmount: Math.max(Math.round(originalSubtotal) - Math.round(subtotal), 0),
        shipping: 0,
        gstIncluded: true,
        total,
        totalPaise,
        sourceFingerprint,
      },
    };
  }

  async function createPaymentLink({ orderId, expiresInSeconds = 86400 }) {
    state.linkCalls.push({ orderId, expiresInSeconds });
    if (state.nextLinkImpl) {
      const fn = state.nextLinkImpl;
      state.nextLinkImpl = null;
      return fn({ orderId, expiresInSeconds, state });
    }
    const order = getRecord(`orders/${orderId}`);
    const intentId = order.paymentLink.intentId;
    const intent = getRecord(`paymentIntents/${intentId}`);
    if (order.payment_status === 'Paid' || order.status !== 'Awaiting Payment') {
      throw new AssistedOrderError(409, 'order_already_paid', 'Order already paid.');
    }
    if (order.paymentLink?.providerLinkId && order.paymentLink.state === 'created') {
      return { reused: true, recovered: false, orderId, intentId, paymentLink: order.paymentLink };
    }
    const refId = intent.referenceId;
    let existing = state.linksByRef.get(refId);
    let recovered = false;
    if (!existing) {
      state.razorpayCreateCount += 1;
      existing = {
        id: `plink_rzp${state.razorpayCreateCount}`,
        short_url: `https://rzp.io/i/rzp${state.razorpayCreateCount}`,
        reference_id: refId,
        status: 'created',
        expire_by: Math.floor(Date.now() / 1000) + expiresInSeconds,
      };
      state.linksByRef.set(refId, existing);
    } else {
      recovered = true;
    }

    const summary = {
      intentId,
      referenceId: refId,
      providerLinkId: existing.id,
      shortUrl: existing.short_url,
      expireBy: existing.expire_by,
      state: 'created',
      generationStatus: 'created',
      attemptCount: (intent.linkGeneration?.attemptCount || 0) + 1,
    };
    await db.runTransaction(async (tx) => {
      const o = await tx.get(db.doc(`orders/${orderId}`));
      const i = await tx.get(db.doc(`paymentIntents/${intentId}`));
      tx.update(i.ref, {
        providerLinkId: existing.id,
        shortUrl: existing.short_url,
        expireBy: existing.expire_by,
        linkState: 'created',
        linkGeneration: { status: 'completed', referenceId: refId, attemptCount: summary.attemptCount },
      });
      tx.update(o.ref, { paymentLink: { ...o.data().paymentLink, ...summary } });
    });
    return { reused: recovered, recovered, orderId, intentId, paymentLink: summary };
  }

  return { state, quoteOrder, createPaymentLink };
}

function seedInventoryWorld() {
  putRecord('users/cust-1', { name: 'Ramesh Sharma', phone: '+919876543210', email: 'cust1@example.com' });
  putRecord('users/cust-member', {
    name: 'Anita Verma',
    phone: '+919811122233',
    email: 'member@example.com',
    isMember: true,
    membershipEnd: '2099-01-01T00:00:00Z',
    discountPercentage: 10,
  });
  putRecord('addresses/addr-1', {
    userId: 'cust-1',
    name: 'Ramesh Sharma',
    phone: '+919876543210',
    address: '12 College Street',
    city: 'Kolkata',
    state: 'West Bengal',
    country: 'India',
    pincode: '700073',
  });
  putRecord('addresses/addr-other', {
    userId: 'someone-else',
    name: 'Stranger',
    phone: '+919800000000',
    address: '10 Park St',
    city: 'Kolkata',
    state: 'West Bengal',
    country: 'India',
    pincode: '700016',
  });
  putRecord('products/ghee', { name: 'A2 Cow Ghee', isActive: true });
  putRecord('products/oil', { name: 'Mustard Oil', isActive: true });
  for (const [path, warehouseStock] of mappings) {
    const weights = { '100': '100 mL', '250': '250 mL', '500': '500 mL', '1L': '1 L', '2L': '2 L', '3L': '3 L' };
    const prices = { '100': 250, '250': 550, '500': 1050, '1L': 320, '2L': 620, '3L': 900 };
    const vId = path.split('/').at(-1);
    putRecord(path, {
      warehouseStock,
      weight: weights[vId],
      price: prices[vId],
      originalPrice: prices[vId] + 50,
      memberPrice: prices[vId] - 30,
      gstPercentage: 5,
      units_in_stock: 0, // Intentionally 0 on variant doc to verify packed-stock authority
    });
  }
  putRecord('products/unmapped/variants/500g', { weight: '500 g', price: 200, units_in_stock: 50 });
  putRecord('products/unmapped', { name: 'Honey', isActive: true });
  putRecord('stockBalances/ghee100', { unit: 'bottles', quantity: 10 });
  putRecord('stockBalances/ghee250', { unit: 'bottles', quantity: 12 });
  putRecord('stockBalances/ghee500', { unit: 'bottles', quantity: 8 });
  putRecord('stockBalances/mustardOil1L', { unit: 'bottles', quantity: 20 });

  putRecord('combos/mixed', {
    name: 'Family Ghee & Oil Combo',
    status: 'active',
    units_in_stock: 0, // Legacy combo stock counter intentionally 0
    pricing: { comboPrice: 820, kpMemberPrice: 760, originalTotalPrice: 950, gstPercentage: 5 },
    items: [
      { productId: 'ghee', variantId: '250', quantity: 1 },
      { productId: 'oil', variantId: '1L', quantity: 1 },
    ],
  });
  putRecord('combos/oil2combo', {
    name: 'Oil Double Pack Combo',
    status: 'active',
    units_in_stock: 99,
    pricing: { comboPrice: 600, kpMemberPrice: 550, originalTotalPrice: 680, gstPercentage: 5 },
    items: [{ productId: 'oil', variantId: '2L', quantity: 1 }],
  });
}

function makeOrderService(bridgeMocks) {
  return createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: (payload) => bridgeMocks.quoteOrder(payload),
    createPaymentLink: (payload) => bridgeMocks.createPaymentLink(payload),
    serverTimestamp: () => 'server-time',
  });
}

const balancesSnapshot = () =>
  Object.fromEntries(
    ['ghee100', 'ghee250', 'ghee500', 'mustardOil1L'].map((k) => [k, getRecord(`stockBalances/${k}`).quantity])
  );
const stockMovementCount = () => [...records.keys()].filter((k) => k.startsWith('stockMovements/')).length;

beforeEach(() => {
  records.clear();
  revision = 0;
  autoSeq = 0;
  seedInventoryWorld();
});

test('Valid individual, combo, and mixed orders freeze snapshots & aggregate shared mustard oil cleanly with zero stock deduction before payment', async () => {
  const bridge = buildBridgeMocks();
  const svc = makeOrderService(bridge);

  // 1. Valid individual product order
  const indiv = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer admin-tok',
    body: {
      requestId: 'req_indiv_00000000001',
      customerId: 'cust-1',
      addressId: 'addr-1',
      items: [{ productId: 'ghee', variantId: '250', quantity: 2 }],
    },
  });
  assert.equal(indiv.status, 'Awaiting Payment');
  assert.equal(indiv.payment_status, 'Pending');
  assert.equal(indiv.stockDeductionStatus, 'reserved');
  assert.match(indiv.orderNumber, /^UV\d{9}$/);
  assert.equal(indiv.pricingSnapshot.total, 1100);
  assert.equal(indiv.pricingSnapshot.totalPaise, 110000);
  assert.equal(indiv.paymentLink.providerLinkId, 'plink_rzp1');
  assert.deepEqual(indiv.packedDemandSnapshot.physicalDemand, { ghee250: 2 });

  // 2. Valid combo order (keeps combo commercial line, ignores units_in_stock: 0)
  const comboOrd = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer admin-tok',
    body: {
      requestId: 'req_combo_00000000002',
      customerId: 'cust-1',
      addressId: 'addr-1',
      items: [{ comboId: 'mixed', quantity: 2 }],
    },
  });
  assert.equal(comboOrd.items.length, 1);
  assert.equal(comboOrd.items[0].itemType, 'combo');
  assert.equal(comboOrd.items[0].unit_price, 820);
  assert.deepEqual(comboOrd.packedDemandSnapshot.physicalDemand, { ghee250: 2, mustardOil1L: 2 });

  // 3 & 4. Mixed individual + multiple combos sharing mustard oil 1L/2L/3L + ghee250
  // ghee250(1) + oil1L(2) + oil2L(2 -> 4L) + oil3L(1 -> 3L) + mixed(3 -> 3 ghee250 + 3 oil1L) + oil2combo(1 -> 2 oil1L)
  // Expected: ghee250 = 4, mustardOil1L = 2 + 4 + 3 + 3 + 2 = 14
  const mixed = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer admin-tok',
    body: {
      requestId: 'req_mixed_00000000003',
      customerId: 'cust-member',
      address: { name: 'Anita', phone: '9811122233', address: '44 Ballygunge', city: 'Kolkata', state: 'WB', pincode: '700019' },
      items: [
        { productId: 'ghee', variantId: '250', quantity: 1, price: 1, unit_price: 1 }, // manipulated client price stripped!
        { productId: 'oil', variantId: '1L', quantity: 2 },
        { productId: 'oil', variantId: '2L', quantity: 2 },
        { productId: 'oil', variantId: '3L', quantity: 1 },
        { comboId: 'mixed', quantity: 3 },
        { comboId: 'oil2combo', quantity: 1 },
      ],
    },
  });
  assert.deepEqual(mixed.packedDemandSnapshot.physicalDemand, { ghee250: 4, mustardOil1L: 14 });
  assert.equal(mixed.pricingSnapshot.kpDiscountPercentage, 10);
  // Phase 4: packed stock is reserved atomically on order creation (2+2+4=8 ghee250, 2+14=16 mustardOil1L)
  // with zero sale movements before verified payment.
  assert.deepEqual(balancesSnapshot(), { ghee100: 10, ghee250: 4, ghee500: 8, mustardOil1L: 4 });
  assert.equal(stockMovementCount(), 3);
});

test('Rejects insufficient stock, unmapped variants, bad customers/addresses/pincodes, client coupons, and price tampering with zero side effects', async () => {
  const bridge = buildBridgeMocks();
  const svc = makeOrderService(bridge);
  const initialOrders = [...records.keys()].filter((k) => k.startsWith('orders/')).length;

  // Missing stable idempotency requestId must reject fail-closed
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer admin-tok',
        body: { customerId: 'cust-1', addressId: 'addr-1', items: [{ productId: 'oil', variantId: '3L', quantity: 1 }] },
      }),
    (err) => err instanceof AssistedOrderError && err.status === 400 && err.code === 'request_id_required'
  );

  // Insufficient shared mustardOil1L: stock has 20, request oil 3L * 7 = 21 bottles
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer admin-tok',
        body: { requestId: 'req_short_00000000004', customerId: 'cust-1', addressId: 'addr-1', items: [{ productId: 'oil', variantId: '3L', quantity: 7 }] },
      }),
    (err) =>
      err instanceof AssistedOrderError &&
      err.status === 409 &&
      err.code === 'insufficient_packed_stock' &&
      err.shortages[0].item === 'mustardOil1L' &&
      err.shortages[0].required === 21 &&
      err.shortages[0].available === 20
  );

  // Variant with only legacy units_in_stock (no stockBalances record) rejects cleanly with zero fallback
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer admin-tok',
        body: { requestId: 'req_unmap_00000000005', customerId: 'cust-1', addressId: 'addr-1', items: [{ productId: 'unmapped', variantId: '500g', quantity: 1 }] },
      }),
    (err) => err instanceof AssistedOrderError && err.code === 'insufficient_packed_stock' && err.shortages[0].reason === 'missing_balance'
  );

  // Invalid coupon / cross-user address / unserviceable pincode / invalid quantity
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer admin-tok',
        body: { requestId: 'req_coupn_00000000006', customerId: 'cust-1', addressId: 'addr-1', couponCode: 'FREE50', items: [{ productId: 'ghee', variantId: '250', quantity: 1 }] },
      }),
    (err) => err instanceof AssistedOrderError && err.code === 'unsupported_coupon' && err.status === 400
  );
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer admin-tok',
        body: { requestId: 'req_addr_000000000007', customerId: 'cust-1', addressId: 'addr-other', items: [{ productId: 'ghee', variantId: '250', quantity: 1 }] },
      }),
    (err) => err instanceof AssistedOrderError && err.code === 'address_not_owned' && err.status === 403
  );
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer admin-tok',
        body: {
          requestId: 'req_pin_0000000000008',
          customerId: 'cust-1',
          address: { name: 'R', phone: '9876543210', address: '12 St', city: 'Kolkata', state: 'WB', pincode: '999999' },
          items: [{ productId: 'ghee', variantId: '250', quantity: 1 }],
        },
      }),
    (err) => err instanceof AssistedOrderError && err.code === 'pincode_unserviceable' && err.status === 422
  );
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer admin-tok',
        body: { requestId: 'req_qty_0000000000009', customerId: 'cust-1', addressId: 'addr-1', items: [{ productId: 'ghee', variantId: '250', quantity: 1.5 }] },
      }),
    (err) => err instanceof AssistedOrderError && err.code === 'invalid_quantity' && err.status === 400
  );

  // Zero orders, intents, links, movements, or balance changes from any rejected attempt!
  assert.equal([...records.keys()].filter((k) => k.startsWith('orders/')).length, initialOrders);
  assert.equal([...records.keys()].filter((k) => k.startsWith('paymentIntents/')).length, 0);
  assert.equal(bridge.state.razorpayCreateCount, 0);
  assert.equal(stockMovementCount(), 0);
});

test('Handles duplicate submissions (sequential & concurrent), TOCTOU pricing changes, and failed/ambiguous payment-link retry recovery', async () => {
  const bridge = buildBridgeMocks();
  const svc = makeOrderService(bridge);
  const reqId = '11111111-2222-4333-8444-555555555555';
  const payload = {
    requestId: reqId,
    customerId: 'cust-1',
    addressId: 'addr-1',
    items: [{ productId: 'ghee', variantId: '250', quantity: 2 }],
  };

  // Concurrent duplicate submission with identical requestId
  const [first, second] = await Promise.all([
    svc.createAssistedOrder({ adminUid: 'admin-1', authorization: 'Bearer t', body: payload }),
    svc.createAssistedOrder({ adminUid: 'admin-1', authorization: 'Bearer t', body: payload }),
  ]);
  assert.equal(first.orderId, reqId);
  assert.equal(second.orderId, reqId);
  assert.equal(first.orderNumber, second.orderNumber);
  assert.equal(bridge.state.razorpayCreateCount, 1);

  // Reusing same requestId with modified payload must reject
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer t',
        body: { ...payload, items: [{ productId: 'ghee', variantId: '250', quantity: 5 }] },
      }),
    (err) => err instanceof AssistedOrderError && err.code === 'request_id_reused' && err.status === 409
  );

  // TOCTOU: product price changes between Storefront quote and Inventory transaction
  const origQuote = bridge.quoteOrder;
  const toctouSvc = createAssistedOrderService({
    db,
    auth: mockAuth,
    assistedStockService: packedStockService,
    availableOrderNumber,
    quoteOrder: (p) => {
      const q = origQuote(p);
      // Mutate live variant price right after Storefront quote returns!
      const v = getRecord('products/ghee/variants/250');
      putRecord('products/ghee/variants/250', { ...v, price: 700 });
      return q;
    },
    createPaymentLink: (p) => bridge.createPaymentLink(p),
    serverTimestamp: () => 'server-time',
  });
  await assert.rejects(
    () =>
      toctouSvc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer t',
        body: { requestId: 'req_toctou_0000000010', customerId: 'cust-1', addressId: 'addr-1', items: [{ productId: 'ghee', variantId: '250', quantity: 1 }] },
      }),
    (err) => err instanceof AssistedOrderError && err.code === 'pricing_changed' && err.status === 409
  );

  // Failure during link generation leaves saved order recoverable via retry endpoint
  const failReqId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  bridge.state.nextLinkImpl = async () => {
    throw new AssistedOrderError(504, 'payment_link_ambiguous', 'Gateway timed out.', { recoverable: true });
  };
  await assert.rejects(
    () =>
      svc.createAssistedOrder({
        adminUid: 'admin-1',
        authorization: 'Bearer t',
        body: {
          requestId: failReqId,
          customerId: 'cust-1',
          addressId: 'addr-1',
          items: [{ comboId: 'mixed', quantity: 1 }],
        },
      }),
    (err) =>
      err instanceof AssistedOrderError &&
      err.code === 'payment_link_ambiguous' &&
      err.orderId === failReqId &&
      err.recoverable === true
  );
  // Safe retry recovers/completes payment link for same orderId without creating second order
  const retried = await svc.retryAssistedPaymentLink({
    orderId: failReqId,
    adminUid: 'admin-1',
    authorization: 'Bearer t',
  });
  assert.equal(retried.orderId, failReqId);
  assert.equal(retried.paymentLink.providerLinkId, 'plink_rzp2');
  assert.equal(retried.paymentLink.state, 'created');
});

test('Frozen snapshot integrity survives catalog mutations & Phase 2B orders pass Phase 2A deduction contract end-to-end', async () => {
  const bridge = buildBridgeMocks();
  const svc = makeOrderService(bridge);

  const created = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer t',
    body: {
      requestId: 'req_frozen_0000000011',
      customerId: 'cust-1',
      addressId: 'addr-1',
      items: [
        { productId: 'ghee', variantId: '250', quantity: 1 },
        { productId: 'oil', variantId: '1L', quantity: 2 },
        { comboId: 'mixed', quantity: 3 },
      ],
    },
  });

  // Mutate combo recipe & product prices AFTER creation
  putRecord('combos/mixed', {
    name: 'Mutated Combo',
    status: 'active',
    pricing: { comboPrice: 9999, gstPercentage: 5 },
    items: [{ productId: 'ghee', variantId: '500', quantity: 10 }],
  });
  putRecord('products/ghee/variants/250', {
    ...getRecord('products/ghee/variants/250'),
    price: 2000,
  });

  // Admin retrieval still sees original frozen pricing and link metadata
  const retrieved = await svc.getAssistedOrder({ orderId: created.orderId });
  assert.equal(retrieved.pricingSnapshot.total, created.pricingSnapshot.total);
  assert.equal(retrieved.paymentLink.providerLinkId, created.paymentLink.providerLinkId);

  // Simulated Phase 2C/2A verified payment capture deducts exact frozen physical stock: 4 ghee250 jars & 5 oil1L bottles
  const deduction = await db.runTransaction((tx) =>
    packedStockService.deductAssistedPackedStock(tx, db.doc(`orders/${created.orderId}`), {
      intentId: created.intentId,
      providerLinkId: created.paymentLink.providerLinkId,
      captureVerified: true,
      actorId: 'webhook:evt_phase2b',
      payment: {
        id: 'pay_phase2b1',
        status: 'captured',
        amount: created.pricingSnapshot.totalPaise,
        currency: 'INR',
      },
    })
  );
  assert.equal(deduction.ok, true, `Unexpected deduction result: ${JSON.stringify(deduction)}`);
  assert.equal(getRecord('stockBalances/ghee250').quantity, 8);
  assert.equal(getRecord('stockBalances/mustardOil1L').quantity, 15);
  assert.equal(getRecord(`stockMovements/sale-${created.orderId}`).changes.length, 2);
});

test('Prevents unpaid fulfillment, manual Paid override, premature invoices, and ensures unpaid cancellation never restores stock', async () => {
  const bridge = buildBridgeMocks();
  const svc = makeOrderService(bridge);

  const created = await svc.createAssistedOrder({
    adminUid: 'admin-1',
    authorization: 'Bearer t',
    body: {
      requestId: 'req_unpaid_0000000012',
      customerId: 'cust-1',
      addressId: 'addr-1',
      items: [{ comboId: 'mixed', quantity: 1 }],
    },
  });

  const adminUser = { uid: 'admin-1', isAdmin: true, role: 'admin' };
  const mockRes = () => ({
    statusCode: 200,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
    end(b) { this.raw = b; },
  });

  // Cannot manually mark an assisted order Paid via adminRecordOfflineOrderPayment
  const payRes = mockRes();
  await adminRecordOfflineOrderPayment(
    {
      user: adminUser,
      params: { orderId: created.orderId },
      body: {
        requestId: '99999999-1111-4222-8333-444444444444',
        paidDate: '2026-12-01',
        amount: 820,
        paymentMode: 'Online',
      },
    },
    payRes
  );
  assert.equal(payRes.statusCode, 400);

  // Cannot enter Placed/Processing/Delivered/Returned while Awaiting Payment
  for (const next of ['Placed', 'Processing', 'Shipped', 'Out for Delivery', 'Delivered', 'Returned']) {
    const r = mockRes();
    await adminUpdateOrderStatus({ user: adminUser, params: { orderId: created.orderId }, body: { status: next } }, r);
    assert.equal(r.statusCode, 409);
  }

  // Invoice rejected while unpaid
  const invRes = mockRes();
  await getOrGenerateInvoice({ user: adminUser, params: { orderId: created.orderId } }, invRes);
  assert.equal(invRes.statusCode, 409);

  // Mock Storefront cancel-payment-link call for adminUpdateOrderStatus('Cancelled')
  const origAxiosPost = axios.post;
  axios.post = async (url, body) => {
    if (url.endsWith(`/api/orders/${created.orderId}/cancel-payment-link`)) {
      return { data: { cancelled: true, state: 'cancelled' } };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  try {
    const cancelRes = mockRes();
    await adminUpdateOrderStatus(
      { user: adminUser, params: { orderId: created.orderId }, body: { status: 'Cancelled' }, headers: { authorization: 'Bearer a' } },
      cancelRes
    );
    assert.equal(cancelRes.statusCode, 200);
  } finally {
    axios.post = origAxiosPost;
  }

  const cancelledOrder = getRecord(`orders/${created.orderId}`);
  assert.equal(cancelledOrder.status, 'Cancelled');
  assert.equal(cancelledOrder.stockDeductionStatus, 'cancelled');
  assert.equal(cancelledOrder.stockReservation?.status, 'released');
  assert.equal(Boolean(cancelledOrder.restocked), false);
  assert.deepEqual(balancesSnapshot(), { ghee100: 10, ghee250: 12, ghee500: 8, mustardOil1L: 20 });
  assert.equal(stockMovementCount(), 2);
  // Cancelled order cannot retry payment link or deduct stock
  await assert.rejects(
    () => svc.retryAssistedPaymentLink({ orderId: created.orderId, authorization: 'Bearer a' }),
    (err) => err instanceof AssistedOrderError && err.code === 'order_not_payable'
  );

  // Ambiguous unrecovered link blocks silent unpaid cancellation until recovered
  putRecord('orders/ord_ambig', {
    orderSource: 'admin_assisted',
    orderChannel: 'online',
    status: 'Awaiting Payment',
    payment_status: 'Pending',
    stockDeductionStatus: 'pending',
    userId: 'cust-1',
    paymentLink: { intentId: 'ast_ambig', providerLinkId: null, generationStatus: 'ambiguous', state: 'pending_generation' },
  });
  const ambigRes = mockRes();
  await adminUpdateOrderStatus(
    { user: adminUser, params: { orderId: 'ord_ambig' }, body: { status: 'Cancelled' }, headers: { authorization: 'Bearer a' } },
    ambigRes
  );
  assert.equal(ambigRes.statusCode, 409);
  assert.equal(getRecord('orders/ord_ambig').status, 'Awaiting Payment');
});

test('Inventory orderRoutes enforce firebaseAuth + requireAdmin on all /admin/assisted endpoints & processingShipment HTTP bridge handles responses/timeouts', async (t) => {
  const originalPost = axios.post;
  t.after(() => {
    axios.post = originalPost;
  });

  // Bridge contract test
  axios.post = async (url, payload, config) => {
    assert.equal(config.maxRedirects, 0);
    assert.equal(config.headers.Authorization, 'Bearer admin-tok');
    if (url.endsWith('/api/payments/admin/assisted-quote')) {
      return { status: 200, data: { valid: true, pricingSnapshot: { totalPaise: 55000 } } };
    }
    if (url.endsWith('/api/payments/admin/assisted-links')) {
      const err = new Error('timeout');
      err.code = 'ETIMEDOUT';
      throw err;
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  const q = await requestAssistedOrderQuote({ customerId: 'c1' }, 'Bearer admin-tok');
  assert.equal(q.valid, true);
  await assert.rejects(
    () => generateAssistedPaymentLinkOnStorefront({ orderId: 'ord_1' }, 'Bearer admin-tok'),
    (err) => err instanceof StorefrontBridgeError && err.status === 504 && err.code === 'storefront_timeout'
  );

  // Express route middleware test (with real firebaseAuth & requireAdmin, and users/{uid}.isAdmin escalation rejected!)
  putRecord('admin/real-admin', { role: 'admin' });
  putRecord('users/fake-user-admin', { isAdmin: true });
  mockAuth.verifyIdToken = async (tok) => {
    if (tok === 'bad') throw new Error('invalid token');
    return { uid: tok };
  };
  const orderControllerStubs = {
    getAllOrders: () => {},
    getOrderById: () => {},
    cancelOrder: () => {},
    updateOrder: () => {},
    trackOrder: () => {},
    getAllOrdersForAdmin: () => {},
    adminCreateOfflineOrder: () => {},
    adminRecordOfflineOrderPayment: () => {},
    adminUpdateOrderStatus: () => {},
    adminGetOrderById: () => {},
    getOrGenerateInvoice: () => {},
    adminCreateAssistedOrder: (_req, res) => res.status(201).json({ ok: true }),
    adminGetAssistedOrderById: (_req, res) => res.status(200).json({ ok: true }),
    adminRetryAssistedPaymentLink: (_req, res) => res.status(200).json({ ok: true }),
    adminGetAssistedCatalog: (_req, res) => res.status(200).json({ ok: true }),
    adminCheckAssistedServiceability: (_req, res) => res.status(200).json({ ok: true }),
    adminQuoteAssistedOrder: (_req, res) => res.status(200).json({ ok: true }),
    adminNotifyAssistedPaymentLinkSms: (_req, res) => res.status(200).json({ ok: true }),
    adminCheckAssistedPaymentStatus: (_req, res) => res.status(200).json({ ok: true }),
    internalDeductAssistedPayment: (_req, res) => res.status(200).json({ ok: true }),
    internalReleaseAssistedReservation: (_req, res) => res.status(200).json({ ok: true }),
  };
  const ocPath = require.resolve('../controllers/orderController');
  const priorOc = require.cache[ocPath];
  const psPath = require.resolve('../services/processingShipment');
  const priorPs = require.cache[psPath];
  require.cache[ocPath] = { id: ocPath, filename: ocPath, loaded: true, exports: orderControllerStubs };
  require.cache[psPath] = { id: psPath, filename: psPath, loaded: true, exports: { refreshTracking: () => {}, generateShippingLabel: () => {} } };
  delete require.cache[require.resolve('../routes/orderRoutes')];
  t.after(() => {
    if (priorOc) require.cache[ocPath] = priorOc; else delete require.cache[ocPath];
    if (priorPs) require.cache[psPath] = priorPs; else delete require.cache[psPath];
    delete require.cache[require.resolve('../routes/orderRoutes')];
  });

  const router = require('../routes/orderRoutes');
  const authMw = router.stack.find((l) => !l.route)?.handle;
  const routes = [
    router.stack.find((l) => l.route?.path === '/admin/assisted' && l.route?.methods.post)?.route,
    router.stack.find((l) => l.route?.path === '/admin/assisted/:orderId' && l.route?.methods.get)?.route,
    router.stack.find((l) => l.route?.path === '/admin/assisted/:orderId/payment-link' && l.route?.methods.post)?.route,
  ];
  for (const r of routes) assert.ok(r);

  async function callRoute(route, tok) {
    const req = { headers: tok ? { authorization: `Bearer ${tok}` } : {}, params: { orderId: 'o1' } };
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    const stack = [authMw, ...route.stack.map((s) => s.handle)];
    let i = 0;
    const step = async () => {
      if (i < stack.length) {
        const fn = stack[i++];
        let nextCalled = false;
        await fn(req, res, async () => { nextCalled = true; await step(); });
        if (!nextCalled) return res;
      }
      return res;
    };
    return step();
  }

  for (const r of routes) {
    assert.equal((await callRoute(r, null)).statusCode, 401);
    assert.equal((await callRoute(r, 'bad')).statusCode, 401);
    assert.equal((await callRoute(r, 'cust-1')).statusCode, 403);
    assert.equal((await callRoute(r, 'fake-user-admin')).statusCode, 403);
    assert.ok([200, 201].includes((await callRoute(r, 'real-admin')).statusCode));
  }
});
