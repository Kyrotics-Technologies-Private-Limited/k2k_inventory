const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test, before, after } = require('node:test');

// Opt-in ONLY. A separate loopback emulator and demo project are mandatory.
// Never reuse APP_ENV or FIREBASE_PROJECT_ID from the application environment.
const host = process.env.ASSISTED_STOCK_EMULATOR_HOST;
if (host && !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host)) throw new Error('Use a dedicated loopback Firestore emulator.');
const options = { skip: !host, timeout: 60_000 };
let db, app, service, mappings;

before(async () => {
  if (!host) return;
  process.env.FIRESTORE_EMULATOR_HOST = host;
  process.env.WAREHOUSE_VARIANTS = JSON.stringify({
    ghee100: { productId: 'ghee', variantId: '100' }, ghee250: { productId: 'ghee', variantId: '250' },
    ghee500: { productId: 'ghee', variantId: '500' }, mustardOil1L: { productId: 'oil', variantId: '1L' },
    mustardOil2L: { productId: 'oil', variantId: '2L' }, mustardOil3L: { productId: 'oil', variantId: '3L' },
  });
  const admin = require('firebase-admin');
  app = admin.initializeApp({ projectId: 'demo-assisted-phase2a' }, 'assisted-stock-emulator');
  db = admin.firestore(app);
  db.settings({ host, ssl: false });
  // The explicitly isolated client is injected into the real warehouse utilities.
  const firebasePath = require.resolve('../firebase/firebase-config');
  require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true,
    exports: { db, FieldValue: admin.firestore.FieldValue } };
  ({ mappings } = require('../services/warehouseVariantMapping'));
  service = require('../services/assistedPackedStockService').createInventoryAssistedPackedStockService();
});

after(async () => {
  if (db) await db.terminate();
  if (app) await app.delete();
});

const oil = quantity => ({ productId: 'oil', variantId: '1L', quantity });
const ghee = quantity => ({ productId: 'ghee', variantId: '250', quantity });
const combo = quantity => ({ comboId: 'mixed', quantity });

async function seed() {
  const batch = db.batch();
  for (const [path, warehouseStock] of mappings) batch.set(db.doc(path), { warehouseStock, units_in_stock: 99 });
  for (const [item, quantity] of Object.entries({ ghee100: 10, ghee250: 12, ghee500: 10, mustardOil1L: 20 })) {
    batch.set(db.doc(`stockBalances/${item}`), { unit: 'bottles', quantity });
  }
  batch.set(db.doc('combos/mixed'), { status: 'active', units_in_stock: 99, items: [ghee(1), oil(1)] });
  await batch.commit();
}

async function pending(items) {
  const orderId = randomBytes(8).toString('hex');
  const intentId = `intent-${orderId}`;
  const providerLinkId = `plink_${orderId}`;
  const payment = { id: `pay_${orderId}`, status: 'captured', amount: 90000, currency: 'INR' };
  const orderRef = db.doc(`orders/${orderId}`);
  await db.runTransaction(async tx => {
    const snapshot = await service.resolveRequirements(tx, items);
    assert.equal((await service.validateAvailability(tx, snapshot)).ok, true);
    tx.create(orderRef, { orderSource: 'admin_assisted', orderChannel: 'online', userId: 'demo-user',
      status: 'Awaiting Payment', payment_status: 'Pending', total_amount: 900, items,
      packedDemandSnapshot: snapshot, stockDeductionStatus: 'pending', paymentLink: { intentId, providerLinkId } });
    tx.create(db.doc(`paymentIntents/${intentId}`), { type: 'order', source: 'admin_assisted', provider: 'razorpay_payment_link',
      orderId, userId: 'demo-user', status: 'created', providerLinkId, amountPaise: payment.amount,
      currency: 'INR', packedDemandHash: snapshot.compositionHash });
  });
  return { orderRef, evidence: { intentId, providerLinkId, payment, captureVerified: true } };
}

const deduct = ({ orderRef, evidence }) => db.runTransaction(tx => service.deductAssistedPackedStock(tx, orderRef, evidence));
const balance = async key => (await db.doc(`stockBalances/${key}`).get()).data().quantity;

test('real Firestore competing transactions: exactly one all-or-nothing sale, one captured review', options, async () => {
  await seed();
  const first = await pending([oil(14), combo(2)]);
  const second = await pending([oil(14), combo(2)]);
  const results = await Promise.all([deduct(first), deduct(second)]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => result.reconciliationRequired).length, 1);
  assert.equal(await balance('mustardOil1L'), 4); assert.equal(await balance('ghee250'), 10);
  assert.equal((await db.doc('combos/mixed').get()).data().units_in_stock, 99);
  for (const [index, item] of [first, second].entries()) {
    const order = (await item.orderRef.get()).data();
    assert.equal(order.stockDeductionStatus, results[index].ok ? 'deducted' : 'review');
    assert.equal(order.payment_status, 'Paid');
    assert.equal((await db.doc(`stockMovements/sale-${item.orderRef.id}`).get()).exists, results[index].ok);
  }
});

test('real Firestore concurrent duplicate capture commits just one deterministic movement', options, async () => {
  await seed(); const item = await pending([ghee(1), oil(2), combo(3)]);
  const results = await Promise.all([deduct(item), deduct(item)]);
  assert.equal(results.filter(result => result.ok).length, 2);
  assert.equal(results.filter(result => result.replayed).length, 1);
  assert.equal(await balance('ghee250'), 8); assert.equal(await balance('mustardOil1L'), 15);
  assert.equal((await db.doc(`stockMovements/sale-${item.orderRef.id}`).get()).data().changes.length, 2);
});

test('real Firestore aborted transaction discards staged balance, movement and paid-state writes', options, async () => {
  await seed(); const item = await pending([ghee(1), oil(2), combo(3)]);
  await assert.rejects(db.runTransaction(async tx => {
    const result = await service.deductAssistedPackedStock(tx, item.orderRef, item.evidence);
    assert.equal(result.ok, true); throw new Error('deliberate abort');
  }), /deliberate abort/);
  assert.equal(await balance('ghee250'), 12); assert.equal(await balance('mustardOil1L'), 20);
  assert.equal((await item.orderRef.get()).data().stockDeductionStatus, 'pending');
  assert.equal((await db.doc(`stockMovements/sale-${item.orderRef.id}`).get()).exists, false);
  assert.equal((await db.doc(`paymentIndex/${item.evidence.payment.id}`).get()).exists, false);
  assert.equal((await deduct(item)).ok, true);
});
