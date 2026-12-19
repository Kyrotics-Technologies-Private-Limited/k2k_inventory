const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test, before, after } = require('node:test');

// Isolated local Firestore Emulator suite testing Phase 2C real ACID concurrency,
// Storefront -> Inventory HMAC integration semantics, duplicate webhooks,
// post-cancellation capture reconciliation, and post-deduction invoice/Shadowfax gates.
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
let adminUpdateOrderStatus;
let getOrGenerateInvoice;

before(async () => {
  if (!host) return;
  process.env.FIRESTORE_EMULATOR_HOST = host;
  process.env.ASSISTED_INTERNAL_SECRET = 'emu_assisted_internal_secret_01';
  process.env.WAREHOUSE_VARIANTS = JSON.stringify({
    ghee100: { productId: 'ghee', variantId: '100' },
    ghee250: { productId: 'ghee', variantId: '250' },
    ghee500: { productId: 'ghee', variantId: '500' },
    mustardOil1L: { productId: 'oil', variantId: '1L' },
    mustardOil2L: { productId: 'oil', variantId: '2L' },
    mustardOil3L: { productId: 'oil', variantId: '3L' },
  });

  const admin = require('firebase-admin');
  app = admin.apps.length ? admin.app() : admin.initializeApp({ projectId: 'demo-assisted-phase2a' });
  db = admin.firestore(app);
  db.settings({ host, ssl: false });

  const FieldValue = admin.firestore.FieldValue;
  const firebasePath = require.resolve('../firebase/firebase-config');
  require.cache[firebasePath] = {
    id: firebasePath,
    filename: firebasePath,
    loaded: true,
    exports: { db, FieldValue, bucket: {}, auth: {}, admin },
  };

  ({ mappings } = require('../services/warehouseVariantMapping'));
  packedService = require('../services/assistedPackedStockService').createInventoryAssistedPackedStockService();
  const { availableOrderNumber } = require('../services/orderNumber');
  const {
    computePricingSourceFingerprint,
    createAssistedOrderService,
  } = require('../services/assistedOrderService');
  ({ adminUpdateOrderStatus, getOrGenerateInvoice } = require('../controllers/orderController'));

  orderService = createAssistedOrderService({
    db,
    auth: {},
    assistedStockService: packedService,
    availableOrderNumber,
    quoteOrder: async ({ customerId, items }) => {
      const userData = (await db.doc(`users/${customerId}`).get()).data();
      const seenV = new Set();
      const seenC = new Set();
      const variantEntries = [];
      const comboEntries = [];
      let total = 0;
      const enriched = [];

      for (const item of items) {
        if (item.itemType === 'combo') {
          const combo = (await db.doc(`combos/${item.comboId}`).get()).data();
          if (!seenC.has(item.comboId)) {
            seenC.add(item.comboId);
            comboEntries.push({ comboId: item.comboId, data: combo });
          }
          total += combo.pricing.comboPrice * item.quantity;
          enriched.push({
            itemType: 'combo',
            comboId: item.comboId,
            combo_id: item.comboId,
            quantity: item.quantity,
            name: combo.name,
            unit_price: combo.pricing.comboPrice,
            componentsSnapshot: combo.items,
            gstPercentage: 5,
            tax_snapshot_version: 2,
          });
        } else {
          const vPath = `products/${item.productId}/variants/${item.variantId}`;
          const v = (await db.doc(vPath).get()).data();
          if (!seenV.has(vPath)) {
            seenV.add(vPath);
            variantEntries.push({ path: vPath, data: v });
          }
          total += v.price * item.quantity;
          enriched.push({
            itemType: 'product',
            productId: item.productId,
            product_id: item.productId,
            variantId: item.variantId,
            variant_id: item.variantId,
            quantity: item.quantity,
            name: `Item ${item.variantId}`,
            unit_price: v.price,
            gstPercentage: 5,
            tax_snapshot_version: 2,
          });
        }
      }

      return {
        valid: true,
        customer: { id: customerId, name: userData.name, phone: userData.phone, email: userData.email },
        addressId: 'emu-addr',
        address: (await db.doc('addresses/emu-addr').get()).data(),
        items: enriched,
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
          sourceFingerprint: computePricingSourceFingerprint({ userData, variantEntries, comboEntries }),
        },
      };
    },
    createPaymentLink: async ({ orderId }) => {
      const orderRef = db.doc(`orders/${orderId}`);
      const order = (await orderRef.get()).data();
      const intentId = order.paymentLink.intentId;
      const safeOrderSuffix = orderId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
      const summary = {
        intentId,
        referenceId: intentId,
        providerLinkId: `plink_${safeOrderSuffix}`,
        shortUrl: `https://rzp.io/i/${safeOrderSuffix}`,
        expireBy: Math.floor(Date.now() / 1000) + 86400,
        state: 'created',
        generationStatus: 'created',
      };
      await db.runTransaction(async (tx) => {
        const [o, i] = await Promise.all([tx.get(orderRef), tx.get(db.doc(`paymentIntents/${intentId}`))]);
        tx.update(i.ref, { providerLinkId: summary.providerLinkId, shortUrl: summary.shortUrl, linkState: 'created' });
        tx.update(o.ref, { paymentLink: { ...o.data().paymentLink, ...summary } });
      });
      return { reused: false, recovered: false, orderId, intentId, paymentLink: summary };
    },
    serverTimestamp: () => FieldValue.serverTimestamp(),
  });
});

after(async () => {
  if (db) await db.terminate();
  if (app) await app.delete();
});

async function seedWorld({ oil = 20, ghee250 = 12 } = {}) {
  const batch = db.batch();
  for (const [vPath, warehouseStock] of mappings) {
    const vId = vPath.split('/').at(-1);
    const prices = { '100': 250, '250': 550, '500': 1050, '1L': 320, '2L': 620, '3L': 900 };
    batch.set(db.doc(vPath), { warehouseStock, weight: vId, price: prices[vId], units_in_stock: 0 });
  }
  batch.set(db.doc('products/ghee'), { name: 'A2 Ghee', isActive: true });
  batch.set(db.doc('products/oil'), { name: 'Mustard Oil', isActive: true });
  batch.set(db.doc('stockBalances/ghee100'), { unit: 'bottles', quantity: 10 });
  batch.set(db.doc('stockBalances/ghee250'), { unit: 'bottles', quantity: ghee250 });
  batch.set(db.doc('stockBalances/ghee500'), { unit: 'bottles', quantity: 10 });
  batch.set(db.doc('stockBalances/mustardOil1L'), { unit: 'bottles', quantity: oil });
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
  batch.set(db.doc('users/emu-cust'), { name: 'Emulator Customer', phone: '+919876543210', email: 'emu@example.com' });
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

test('Emulator Phase 2C: Concurrent payment_link.paid + payment.captured webhooks deduct once cleanly & unlock invoice', options, async () => {
  await seedWorld({ oil: 20, ghee250: 12 });
  const reqId = `req2c_dup_${randomBytes(6).toString('hex')}`;
  const created = await orderService.createAssistedOrder({
    adminUid: 'admin-emu',
    authorization: 'Bearer t',
    body: {
      requestId: reqId,
      customerId: 'emu-cust',
      addressId: 'emu-addr',
      items: [{ productId: 'ghee', variantId: '250', quantity: 1 }, { comboId: 'mixed', quantity: 2 }],
    },
  });

  // Simulated concurrent payment_link.paid + payment.captured webhooks racing through Inventory service
  const payment = { id: `pay_${randomBytes(5).toString('hex')}`, status: 'captured', amount: created.pricingSnapshot.totalPaise, currency: 'INR' };
  const [res1, res2] = await Promise.all([
    orderService.deductAssistedOrderOnVerifiedPayment({
      orderId: created.orderId,
      intentId: created.intentId,
      providerLinkId: created.paymentLink.providerLinkId,
      payment,
      captureVerified: true,
      actorId: 'webhook:payment_link.paid',
    }),
    orderService.deductAssistedOrderOnVerifiedPayment({
      orderId: created.orderId,
      intentId: created.intentId,
      providerLinkId: created.paymentLink.providerLinkId,
      payment,
      captureVerified: true,
      actorId: 'webhook:payment.captured',
    }),
  ]);

  assert.equal([res1, res2].filter((r) => r.ok).length, 2);
  assert.equal([res1, res2].filter((r) => r.replayed).length, 1);
  assert.equal((await db.doc('stockBalances/ghee250').get()).data().quantity, 9);
  assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 18);
  assert.equal((await db.doc(`orders/${created.orderId}`).get()).data().status, 'Placed');

  // Move to Processing (simulating carrier booking) & verify invoice downloads cleanly!
  await db.doc(`orders/${created.orderId}`).update({ status: 'Processing' });
  const invRes = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, end(b) { this.buf = b; }, json(b) { this.body = b; return this; } };
  await getOrGenerateInvoice({ params: { orderId: created.orderId }, user: { uid: 'admin-emu', isAdmin: true } }, invRes);
  assert.equal(invRes.statusCode, 200);
  assert.ok(Buffer.isBuffer(invRes.buf) && invRes.buf.length > 500);
});

test('Emulator Phase 2C: Payment after cancellation records reconciliation incident cleanly & concurrent orders never go negative', options, async () => {
  await seedWorld({ oil: 10, ghee250: 10 });

  // Order cancelled BEFORE late webhook capture arrives
  const reqCancel = `req2c_cancel_${randomBytes(6).toString('hex')}`;
  const cancelled = await orderService.createAssistedOrder({
    adminUid: 'admin-emu',
    authorization: 'Bearer t',
    body: { requestId: reqCancel, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ comboId: 'mixed', quantity: 2 }] },
  });
  await db.runTransaction((tx) =>
    packedService.releaseAssistedStockReservation(tx, db.doc(`orders/${cancelled.orderId}`), {
      reason: 'cancelled',
      actorId: 'admin-emu',
    })
  );
  await db.doc(`orders/${cancelled.orderId}`).update({ status: 'Cancelled', stockDeductionStatus: 'cancelled' });

  const lateCapture = await orderService.deductAssistedOrderOnVerifiedPayment({
    orderId: cancelled.orderId,
    intentId: cancelled.intentId,
    providerLinkId: cancelled.paymentLink.providerLinkId,
    payment: { id: `pay_${randomBytes(5).toString('hex')}`, status: 'captured', amount: cancelled.pricingSnapshot.totalPaise, currency: 'INR' },
    captureVerified: true,
    actorId: 'webhook:payment_link.paid',
  });
  assert.equal(lateCapture.ok, false);
  assert.equal(lateCapture.code, 'payment_after_cancellation');
  assert.equal(lateCapture.reconciliationRequired, true);
  assert.equal((await db.doc(`orders/${cancelled.orderId}`).get()).data().status, 'Cancelled');
  assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 10);

  // Two competing assisted orders each requesting 6 bottles when 10 exist -> 1 reserved (4 left), 1 rejected
  const raceCreate = await Promise.allSettled([
    orderService.createAssistedOrder({
      adminUid: 'admin-emu',
      authorization: 'Bearer t',
      body: { requestId: `req2c_raceA_${randomBytes(5).toString('hex')}`, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ productId: 'oil', variantId: '3L', quantity: 2 }] },
    }),
    orderService.createAssistedOrder({
      adminUid: 'admin-emu',
      authorization: 'Bearer t',
      body: { requestId: `req2c_raceB_${randomBytes(5).toString('hex')}`, customerId: 'emu-cust', addressId: 'emu-addr', items: [{ productId: 'oil', variantId: '3L', quantity: 2 }] },
    }),
  ]);
  const createdRace = raceCreate.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const rejectedRace = raceCreate.filter((r) => r.status === 'rejected').map((r) => r.reason);
  assert.equal(createdRace.length, 1);
  assert.equal(rejectedRace.length, 1);
  assert.equal(rejectedRace[0].code, 'insufficient_packed_stock');
  const d1 = await orderService.deductAssistedOrderOnVerifiedPayment({
    orderId: createdRace[0].orderId,
    intentId: createdRace[0].intentId,
    providerLinkId: createdRace[0].paymentLink.providerLinkId,
    payment: { id: `pay_${randomBytes(5).toString('hex')}`, status: 'captured', amount: createdRace[0].pricingSnapshot.totalPaise, currency: 'INR' },
    captureVerified: true,
  });
  assert.equal(d1.ok, true);
  assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 4);
});

test('Emulator Cross-Channel: Assisted Order + deductOrderStock race on shared mustardOil1L never oversells and restores cleanly', options, async () => {
  await seedWorld({ oil: 4, ghee250: 6 });
  const { deductOrderStock, restoreOrderStock } = require('../services/checkoutStockService');

  const assisted = await orderService.createAssistedOrder({
    adminUid: 'admin-emu',
    authorization: 'Bearer t',
    body: {
      requestId: `req_cross_${randomBytes(6).toString('hex')}`,
      customerId: 'emu-cust',
      addressId: 'emu-addr',
      items: [
        { comboId: 'mixed', quantity: 1 },
        { productId: 'oil', variantId: '2L', quantity: 1 },
      ],
    },
  });
  // Upon creation, assisted order reserves 3 bottles (4 -> 1) and 1 ghee250 (6 -> 5).
  assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 1);

  const channelOrderId = `offline_cross_${randomBytes(5).toString('hex')}`;
  const channelRef = db.doc(`orders/${channelOrderId}`);

  const assistedPromise = orderService.deductAssistedOrderOnVerifiedPayment({
    orderId: assisted.orderId,
    intentId: assisted.intentId,
    providerLinkId: assisted.paymentLink.providerLinkId,
    payment: { id: `pay_${randomBytes(5).toString('hex')}`, status: 'captured', amount: assisted.pricingSnapshot.totalPaise, currency: 'INR' },
    captureVerified: true,
    actorId: 'webhook:payment_link.paid',
  });

  const channelPromise = db.runTransaction(async (tx) => {
    const deducted = await deductOrderStock(
      tx,
      channelRef,
      [{ productId: 'oil', variantId: '2L', quantity: 1, unit_price: 727 }],
      'offline-admin',
      { allowCustomPrice: true }
    );
    tx.create(channelRef, {
      userId: 'emu-cust',
      orderChannel: 'offline',
      status: 'Placed',
      items: deducted.items,
      stockDeduction: deducted.stockDeduction,
      restocked: false,
    });
    return { ok: true };
  }).catch((err) => ({ ok: false, status: err.status || 500, message: err.message }));

  const [assistedOutcome, channelOutcome] = await Promise.all([assistedPromise, channelPromise]);
  // 3 + 2 = 5 > 4 -> at most one channel can deduct; both cannot succeed.
  assert.equal([assistedOutcome.ok, channelOutcome.ok].filter(Boolean).length, 1);

  const oilAfter = (await db.doc('stockBalances/mustardOil1L').get()).data().quantity;
  const gheeAfter = (await db.doc('stockBalances/ghee250').get()).data().quantity;
  assert.ok(oilAfter >= 0 && gheeAfter >= 0);

  if (assistedOutcome.ok) {
    assert.equal(oilAfter, 1);
    assert.equal(gheeAfter, 5);
    assert.equal(channelOutcome.ok, false);
    // Reversing committed assisted order restores exact physical demand once
    const wonOrder = (await db.doc(`orders/${assisted.orderId}`).get()).data();
    await db.runTransaction(async (tx) => {
      const reviewNeeded = await restoreOrderStock(tx, db.doc(`orders/${assisted.orderId}`), wonOrder, 'admin-emu');
      assert.equal(reviewNeeded, false);
      tx.update(db.doc(`orders/${assisted.orderId}`), { status: 'Cancelled', restocked: true });
    });
    assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 4);
    assert.equal((await db.doc('stockBalances/ghee250').get()).data().quantity, 6);
  } else {
    assert.equal(assistedOutcome.code, 'stock_review');
    assert.equal(oilAfter, 2);
    assert.equal(gheeAfter, 6);
    const wonOrder = (await channelRef.get()).data();
    await db.runTransaction(async (tx) => {
      await restoreOrderStock(tx, channelRef, wonOrder, 'offline-admin');
      tx.update(channelRef, { status: 'Cancelled', restocked: true });
    });
    assert.equal((await db.doc('stockBalances/mustardOil1L').get()).data().quantity, 4);
  }
});
