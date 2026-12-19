const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test, before, after } = require('node:test');

// Isolated local Firestore Emulator suite for Phase 2B + Phase 2A compatibility.
// Never connects to testing or production Firebase projects.
const host = process.env.ASSISTED_STOCK_EMULATOR_HOST;
if (host && !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host)) {
  throw new Error('Use a dedicated loopback Firestore emulator.');
}
const options = { skip: !host, timeout: 60_000 };

let db;
let app;
let packedService;
let mappings;
let orderService;
let linkMode = 'normal';
let razorpayCreateCalls = 0;
const razorpayLinksByRef = new Map();

before(async () => {
  if (!host) return;
  process.env.FIRESTORE_EMULATOR_HOST = host;
  process.env.WAREHOUSE_VARIANTS = JSON.stringify({
    ghee100: { productId: 'ghee', variantId: '100' },
    ghee250: { productId: 'ghee', variantId: '250' },
    ghee500: { productId: 'ghee', variantId: '500' },
    mustardOil1L: { productId: 'oil', variantId: '1L' },
    mustardOil2L: { productId: 'oil', variantId: '2L' },
    mustardOil3L: { productId: 'oil', variantId: '3L' },
  });

  const admin = require('firebase-admin');
  app = admin.initializeApp({ projectId: 'demo-assisted-phase2a' }, 'assisted-phase2b-emulator');
  db = admin.firestore(app);
  db.settings({ host, ssl: false });

  const firebasePath = require.resolve('../firebase/firebase-config');
  require.cache[firebasePath] = {
    id: firebasePath,
    filename: firebasePath,
    loaded: true,
    exports: { db, FieldValue: admin.firestore.FieldValue, auth: {} },
  };

  ({ mappings } = require('../services/warehouseVariantMapping'));
  packedService = require('../services/assistedPackedStockService').createInventoryAssistedPackedStockService();
  const { availableOrderNumber } = require('../services/orderNumber');
  const {
    AssistedOrderError,
    computePricingSourceFingerprint,
    createAssistedOrderService,
  } = require('../services/assistedOrderService');

  async function quoteOrder({ customerId, items, addressId, address }) {
    const userData = (await db.doc(`users/${customerId}`).get()).data();
    if (!userData) throw new AssistedOrderError(404, 'customer_not_found', 'Customer missing.');
    const addr = addressId ? (await db.doc(`addresses/${addressId}`).get()).data() : address;
    const seenV = new Set();
    const seenC = new Set();
    const variantEntries = [];
    const comboEntries = [];
    let total = 0;
    const enrichedItems = [];

    for (const item of items) {
      if (item.itemType === 'combo') {
        const combo = (await db.doc(`combos/${item.comboId}`).get()).data();
        if (!seenC.has(item.comboId)) {
          seenC.add(item.comboId);
          comboEntries.push({ comboId: item.comboId, data: combo });
        }
        total += combo.pricing.comboPrice * item.quantity;
        enrichedItems.push({
          itemType: 'combo',
          comboId: item.comboId,
          combo_id: item.comboId,
          quantity: item.quantity,
          name: combo.name,
          unit_price: combo.pricing.comboPrice,
          componentsSnapshot: combo.items,
        });
      } else {
        const vPath = `products/${item.productId}/variants/${item.variantId}`;
        const v = (await db.doc(vPath).get()).data();
        if (!seenV.has(vPath)) {
          seenV.add(vPath);
          variantEntries.push({ path: vPath, data: v });
        }
        total += v.price * item.quantity;
        enrichedItems.push({
          itemType: 'product',
          productId: item.productId,
          product_id: item.productId,
          variantId: item.variantId,
          variant_id: item.variantId,
          quantity: item.quantity,
          name: `Product ${item.variantId}`,
          unit_price: v.price,
        });
      }
    }

    const sourceFingerprint = computePricingSourceFingerprint({ userData, variantEntries, comboEntries });
    return {
      valid: true,
      customer: { id: customerId, name: userData.name, phone: userData.phone, email: userData.email || null },
      addressId: addressId || null,
      address: addr,
      items: enrichedItems,
      pricingSnapshot: {
        version: 1,
        currency: 'INR',
        kpDiscountPercentage: 0,
        subtotal: Math.round(total),
        originalSubtotal: Math.round(total),
        kpDiscountAmount: 0,
        shipping: 0,
        total: Math.round(total),
        totalPaise: Math.round(total) * 100,
        sourceFingerprint,
      },
    };
  }

  async function createPaymentLink({ orderId }) {
    const orderSnap = await db.doc(`orders/${orderId}`).get();
    const order = orderSnap.data();
    const intentId = order.paymentLink.intentId;
    const intentRef = db.doc(`paymentIntents/${intentId}`);
    const orderRef = db.doc(`orders/${orderId}`);

    const claim = await db.runTransaction(async (tx) => {
      const [oSnap, iSnap] = await Promise.all([tx.get(orderRef), tx.get(intentRef)]);
      const o = oSnap.data();
      const i = iSnap.data();
      if (o.payment_status === 'Paid' || i.status === 'paid') {
        throw new AssistedOrderError(409, 'order_already_paid', 'Already paid');
      }
      if (i.providerLinkId) {
        return { existing: { id: i.providerLinkId, short_url: i.shortUrl, reference_id: i.referenceId, expire_by: i.expireBy }, refId: i.referenceId };
      }
      if (i.linkGeneration?.status === 'in_flight') {
        throw new AssistedOrderError(409, 'payment_link_in_progress', 'In flight');
      }
      tx.update(iRefOr(tx, intentRef), {
        linkGeneration: { status: 'in_flight', referenceId: i.referenceId, attemptCount: (i.linkGeneration?.attemptCount || 0) + 1 },
      });
      return { existing: null, refId: i.referenceId };
    });

    function iRefOr(_tx, ref) {
      return ref;
    }

    if (claim.existing) {
      return { reused: true, recovered: false, orderId, intentId, paymentLink: order.paymentLink };
    }

    let created = razorpayLinksByRef.get(claim.refId);
    let recovered = false;
    if (!created) {
      razorpayCreateCalls += 1;
      created = {
        id: `plink_emu${razorpayCreateCalls}`,
        short_url: `https://rzp.io/i/emu${razorpayCreateCalls}`,
        reference_id: claim.refId,
        expire_by: Math.floor(Date.now() / 1000) + 86400,
      };
      razorpayLinksByRef.set(claim.refId, created);
    } else {
      recovered = true;
    }

    if (linkMode === 'fail_tx2') {
      linkMode = 'normal';
      await db.runTransaction(async (tx) => {
        const i = await tx.get(intentRef);
        tx.update(i.ref, { linkGeneration: { status: 'ambiguous', referenceId: claim.refId, attemptCount: 1 } });
      });
      throw new AssistedOrderError(503, 'payment_link_persistence_failed', 'DB persistence retry required', {
        orderId,
        intentId,
        providerLinkId: created.id,
        recoverable: true,
      });
    }

    const summary = {
      intentId,
      referenceId: claim.refId,
      providerLinkId: created.id,
      shortUrl: created.short_url,
      expireBy: created.expire_by,
      state: 'created',
      generationStatus: 'created',
    };
    await db.runTransaction(async (tx) => {
      const [oSnap, iSnap] = await Promise.all([tx.get(orderRef), tx.get(intentRef)]);
      tx.update(iSnap.ref, {
        providerLinkId: created.id,
        shortUrl: created.short_url,
        expireBy: created.expire_by,
        linkState: 'created',
        linkGeneration: { status: 'completed', referenceId: claim.refId },
      });
      tx.update(oSnap.ref, { paymentLink: { ...oSnap.data().paymentLink, ...summary } });
    });

    return { reused: recovered, recovered, orderId, intentId, paymentLink: summary };
  }

  orderService = createAssistedOrderService({
    db,
    auth: {},
    assistedStockService: packedService,
    availableOrderNumber,
    quoteOrder,
    createPaymentLink,
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
  });
});

after(async () => {
  if (db) await db.terminate();
  if (app) await app.delete();
});

async function seedEmulatorWorld(oilBalance = 20, ghee250Balance = 12) {
  razorpayCreateCalls = 0;
  razorpayLinksByRef.clear();
  linkMode = 'normal';

  const batch = db.batch();
  for (const [vPath, warehouseStock] of mappings) {
    const vId = vPath.split('/').at(-1);
    const prices = { '100': 250, '250': 550, '500': 1050, '1L': 320, '2L': 620, '3L': 900 };
    batch.set(db.doc(vPath), { warehouseStock, weight: vId, price: prices[vId], units_in_stock: 0 });
  }
  batch.set(db.doc('products/ghee'), { name: 'A2 Ghee', isActive: true });
  batch.set(db.doc('products/oil'), { name: 'Mustard Oil', isActive: true });
  batch.set(db.doc('stockBalances/ghee100'), { unit: 'bottles', quantity: 10 });
  batch.set(db.doc('stockBalances/ghee250'), { unit: 'bottles', quantity: ghee250Balance });
  batch.set(db.doc('stockBalances/ghee500'), { unit: 'bottles', quantity: 10 });
  batch.set(db.doc('stockBalances/mustardOil1L'), { unit: 'bottles', quantity: oilBalance });
  batch.set(db.doc('combos/mixed'), {
    name: 'Mixed Combo',
    status: 'active',
    units_in_stock: 0,
    pricing: { comboPrice: 820, originalTotalPrice: 950, gstPercentage: 5 },
    items: [
      { productId: 'ghee', variantId: '250', quantity: 1 },
      { productId: 'oil', variantId: '1L', quantity: 1 },
    ],
  });
  batch.set(db.doc('users/emu-cust'), {
    name: 'Emulator Customer',
    phone: '+919876543210',
    email: 'emu@example.com',
  });
  batch.set(db.doc('addresses/emu-addr'), {
    userId: 'emu-cust',
    name: 'Emulator Customer',
    phone: '+919876543210',
    address: '10 MG Road',
    city: 'Kolkata',
    state: 'West Bengal',
    country: 'India',
    pincode: '700001',
  });
  await batch.commit();
}

test('Emulator: Phase 2B order creation persists Awaiting Payment + snapshot, leaves stock untouched, and passes Phase 2A deduction even after combo edits', options, async () => {
  await seedEmulatorWorld(20, 12);

  const created = await orderService.createAssistedOrder({
    adminUid: 'admin-emu',
    authorization: 'Bearer t',
    body: {
      requestId: `req_emu_frozen_${randomBytes(6).toString('hex')}`,
      customerId: 'emu-cust',
      addressId: 'emu-addr',
      items: [
        { productId: 'ghee', variantId: '250', quantity: 1 },
        { productId: 'oil', variantId: '2L', quantity: 1 }, // 2L * 1 = 2 bottles
        { comboId: 'mixed', quantity: 3 }, // 3 ghee250 + 3 oil1L
      ],
    },
  });
  assert.equal(created.status, 'Awaiting Payment');
  assert.equal(created.stockDeductionStatus, 'reserved');
  assert.deepEqual(created.packedDemandSnapshot.physicalDemand, { ghee250: 4, mustardOil1L: 5 });
  assert.equal((await db.doc('stockBalances/ghee250').get()).data().quantity, 8);
  assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 15);
  assert.equal((await db.doc(`stockMovements/reserve-${created.orderId}`).get()).exists, true);
  assert.equal((await db.doc(`stockMovements/sale-${created.orderId}`).get()).exists, false);

  // Mutate combo recipe after creation
  await db.doc('combos/mixed').update({
    items: [{ productId: 'ghee', variantId: '500', quantity: 5 }],
  });

  // Execute Phase 2A deduction cleanly against the Phase 2B order & intent
  const ded = await db.runTransaction((tx) =>
    packedService.deductAssistedPackedStock(tx, db.doc(`orders/${created.orderId}`), {
      intentId: created.intentId,
      providerLinkId: created.paymentLink.providerLinkId,
      captureVerified: true,
      actorId: 'webhook:emu1',
      payment: {
        id: `pay_${randomBytes(4).toString('hex')}`,
        status: 'captured',
        amount: created.pricingSnapshot.totalPaise,
        currency: 'INR',
      },
    })
  );
  assert.equal(ded.ok, true);
  assert.equal((await db.doc('stockBalances/ghee250').get()).data().quantity, 8);
  assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 15);
});

test('Emulator: Concurrent competing duplicate submissions & persistence-failure retry recovery commit cleanly without duplicate orders/links', options, async () => {
  await seedEmulatorWorld(20, 12);
  const reqId = `reqemu_${randomBytes(8).toString('hex')}`;

  const [r1, r2] = await Promise.all([
    orderService.createAssistedOrder({
      adminUid: 'admin-emu',
      authorization: 'Bearer t',
      body: { requestId: reqId, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ comboId: 'mixed', quantity: 1 }] },
    }),
    orderService.createAssistedOrder({
      adminUid: 'admin-emu',
      authorization: 'Bearer t',
      body: { requestId: reqId, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ comboId: 'mixed', quantity: 1 }] },
    }),
  ]);
  assert.equal(r1.orderId, reqId);
  assert.equal(r2.orderId, reqId);
  assert.equal(r1.orderNumber, r2.orderNumber);
  assert.equal(razorpayCreateCalls, 1);

  // Provider success followed by Tx 2 failure -> retry recovers exact link cleanly
  const failReqId = `reqfail_${randomBytes(8).toString('hex')}`;
  linkMode = 'fail_tx2';
  await assert.rejects(
    () =>
      orderService.createAssistedOrder({
        adminUid: 'admin-emu',
        authorization: 'Bearer t',
        body: { requestId: failReqId, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ comboId: 'mixed', quantity: 1 }] },
      }),
    (err) => err.code === 'payment_link_persistence_failed' && err.orderId === failReqId
  );
  const retried = await orderService.retryAssistedPaymentLink({
    orderId: failReqId,
    adminUid: 'admin-emu',
    authorization: 'Bearer t',
  });
  assert.equal(retried.recovered, true);
  assert.equal(razorpayCreateCalls, 2); // Only 1 new create across both attempts for failReqId!
});

test('Emulator: Concurrent assisted orders exceeding remaining stock never produce negative stock (one reserved, one rejected)', options, async () => {
  await seedEmulatorWorld(10, 10);

  const settled = await Promise.allSettled([
    orderService.createAssistedOrder({
      adminUid: 'admin-emu',
      authorization: 'Bearer t',
      body: { requestId: `req_race1_${randomBytes(6).toString('hex')}`, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ productId: 'oil', variantId: '3L', quantity: 2 }] }, // 6 bottles
    }),
    orderService.createAssistedOrder({
      adminUid: 'admin-emu',
      authorization: 'Bearer t',
      body: { requestId: `req_race2_${randomBytes(6).toString('hex')}`, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ productId: 'oil', variantId: '3L', quantity: 2 }] }, // 6 bottles
    }),
  ]);

  const created = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const rejected = settled.filter((r) => r.status === 'rejected').map((r) => r.reason);
  assert.equal(created.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].code, 'insufficient_packed_stock');

  const cap = await db.runTransaction((tx) =>
    packedService.deductAssistedPackedStock(tx, db.doc(`orders/${created[0].orderId}`), {
      intentId: created[0].intentId,
      providerLinkId: created[0].paymentLink.providerLinkId,
      captureVerified: true,
      actorId: 'webhook:race',
      payment: { id: `pay_race0${randomBytes(3).toString('hex')}`, status: 'captured', amount: created[0].pricingSnapshot.totalPaise, currency: 'INR' },
    })
  );
  assert.equal(cap.ok, true);
  assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 4);
});
