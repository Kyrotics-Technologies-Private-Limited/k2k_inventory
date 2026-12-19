const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');

// Isolated optimistic transaction double. Simultaneous callbacks can observe the
// same version; the losing commit retries from fresh reads. No Firebase SDK,
// credentials, network calls or shared testing database are used by this suite.
const records = new Map();
let revision = 0;
let retries = 0;
let abortWrite = null;
let forceRetry = false;
const clone = value => structuredClone(value);
const ref = path => ({ path, id: path.split('/').at(-1) });
function put(path, data) { records.set(path, { data: clone(data), version: ++revision }); }
function value(path) { return clone(records.get(path)?.data); }
function read(reference) {
  const data = value(reference.path);
  return { ref: reference, id: reference.id, exists: data !== undefined, data: () => clone(data) };
}
const db = {
  doc: ref,
  collection: name => ({ doc: id => ref(`${name}/${id}`) }),
  async runTransaction(callback) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const versions = new Map();
      const writes = new Map();
      const get = reference => {
        assert.equal(writes.size, 0, 'Firestore reads must precede all writes');
        versions.set(reference.path, records.get(reference.path)?.version ?? 0);
        return read(reference);
      };
      const write = (reference, data, kind) => {
        if (reference.path === abortWrite) throw new Error('simulated write failure');
        if (kind === 'update') assert.ok(records.has(reference.path));
        writes.set(reference.path, { data: kind === 'update' ? { ...value(reference.path), ...clone(data) } : clone(data), kind });
      };
      const result = await callback({
        get: async reference => get(reference),
        getAll: async (...references) => references.map(get),
        set: (reference, data) => write(reference, data, 'set'),
        update: (reference, data) => write(reference, data, 'update'),
        create: (reference, data) => write(reference, data, 'create'),
      });
      // Yield before the atomic commit so Promise.all actually contends.
      await new Promise(resolve => setImmediate(resolve));
      if (forceRetry && writes.size) { forceRetry = false; retries++; continue; }
      if ([...versions].some(([path, version]) => (records.get(path)?.version ?? 0) !== version)) { retries++; continue; }
      for (const [path, entry] of writes) if (entry.kind === 'create' && records.has(path)) throw new Error('duplicate creation');
      for (const [path, entry] of writes) put(path, entry.data);
      return result;
    }
    throw new Error('transaction retries exhausted');
  },
};

process.env.WAREHOUSE_VARIANTS = JSON.stringify({
  ghee100: { productId: 'ghee', variantId: '100' },
  ghee250: { productId: 'ghee', variantId: '250' },
  ghee500: { productId: 'ghee', variantId: '500' },
  mustardOil1L: { productId: 'oil', variantId: '1L' },
  mustardOil2L: { productId: 'oil', variantId: '2L' },
  mustardOil3L: { productId: 'oil', variantId: '3L' },
});
// Exercise the real Inventory mapping and warehouse writer against the double.
const firebasePath = require.resolve('../firebase/firebase-config');
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db, FieldValue: { serverTimestamp: () => 'server-time' } } };
const { createInventoryAssistedPackedStockService } = require('../services/assistedPackedStockService');
const { mappings } = require('../services/warehouseVariantMapping');
const service = createInventoryAssistedPackedStockService();
const product = (productId, variantId, quantity = 1) => ({ productId, variantId, quantity });
const oil = (variantId = '1L', quantity = 1) => product('oil', variantId, quantity);
const ghee = (variantId = '250', quantity = 1) => product('ghee', variantId, quantity);
const combo = (comboId = 'mixed', quantity = 1) => ({ comboId, quantity });
const mixedItems = () => [ghee(), oil('1L', 2), combo('mixed', 3)];
const resolve = items => db.runTransaction(tx => service.resolveRequirements(tx, items));
const available = snapshot => db.runTransaction(tx => service.validateAvailability(tx, snapshot));
const balance = item => value(`stockBalances/${item}`).quantity;
const movementCount = () => [...records.keys()].filter(path => path.startsWith('stockMovements/')).length;
const incidentCount = () => [...records.keys()].filter(path => path.startsWith('paymentIncidents/')).length;
const stockState = () => [...records].filter(([path]) => /^(stockBalances|stockMovements|combos|products)\//.test(path)).map(([path, entry]) => [path, clone(entry)]);

beforeEach(() => {
  records.clear(); revision = 0; retries = 0; abortWrite = null; forceRetry = false;
  for (const [path, mapping] of mappings) put(path, { units_in_stock: 99, inStock: true, warehouseStock: mapping });
  for (const [item, quantity] of Object.entries({ ghee100: 8, ghee250: 12, ghee500: 9, mustardOil1L: 20 })) {
    put(`stockBalances/${item}`, { quantity, unit: 'bottles' });
  }
  put('stockBalances/gheeBulk', { unit: 'mL', quantity: 10000 });
  put('stockBalances/mustardOilBulk', { unit: 'mL', quantity: 20000 });
  put('products/tea/variants/regular', { units_in_stock: 70 });
  put('combos/mixed', { status: 'active', units_in_stock: 100, items: [ghee(), oil()] });
  put('combos/other', { status: 'active', units_in_stock: 44, items: [ghee('250', 2), oil('2L')] });
});

async function pending(orderId, items, overrides = {}) {
  const snapshot = await resolve(items);
  const intentId = `intent-${orderId}`;
  const providerLinkId = `plink_${orderId}`;
  const payment = { id: `pay_${orderId}`, status: 'captured', amount: 90000, currency: 'INR' };
  put(`orders/${orderId}`, {
    orderSource: 'admin_assisted', orderChannel: 'online', orderNumber: `UV${orderId}`,
    userId: 'customer', status: 'Awaiting Payment', payment_status: 'Pending', total_amount: 900,
    items, packedDemandSnapshot: snapshot, stockDeductionStatus: 'pending', paymentLink: { intentId, providerLinkId }, ...overrides,
  });
  put(`paymentIntents/${intentId}`, { type: 'order', source: 'admin_assisted', provider: 'razorpay_payment_link',
    orderId, userId: 'customer', status: 'created', providerLinkId, amountPaise: 90000, currency: 'INR', packedDemandHash: snapshot.compositionHash });
  return { intentId, providerLinkId, payment, captureVerified: true };
}
const deduct = (orderId, evidence) => db.runTransaction(tx => service.deductAssistedPackedStock(tx, ref(`orders/${orderId}`), evidence));

test('single ghee variant maps to its exact jar stock', async () => {
  assert.deepEqual((await resolve([ghee('500', 2)])).physicalDemand, { ghee500: 2 });
});
test('all ghee sizes remain separate and oil sizes share 1L packed balance', async () => {
  assert.deepEqual((await resolve([ghee('100'), ghee('250', 2), ghee('500'), oil(), oil('2L'), oil('3L')])).physicalDemand,
    { ghee100: 1, ghee250: 2, ghee500: 1, mustardOil1L: 6 });
});
test('one combo expands to existing composition, not its independent balance', async () => {
  assert.deepEqual((await resolve([combo()])).physicalDemand, { ghee250: 1, mustardOil1L: 1 });
});
test('multiple quantities of one combo multiply component demand', async () => {
  assert.deepEqual((await resolve([combo('mixed', 3)])).physicalDemand, { ghee250: 3, mustardOil1L: 3 });
});
test('multiple combos, repeated variants and overlapping oil aliases aggregate together', async () => {
  assert.deepEqual((await resolve([combo('mixed', 2), combo('other', 2), ghee(), ghee(), oil('3L')])).physicalDemand,
    { ghee250: 8, mustardOil1L: 9 });
});
test('illustrative mixed order produces 4 jars and 5 bottles, preserving original items', async () => {
  const items = mixedItems(); const before = clone(items); const snapshot = await resolve(items);
  assert.deepEqual(snapshot.physicalDemand, { ghee250: 4, mustardOil1L: 5 });
  assert.deepEqual(items, before); assert.equal(snapshot.items[2].itemType, 'combo');
});
test('duplicate components in a combo and duplicate combo lines aggregate once per physical key', async () => {
  put('combos/duplicate', { items: [oil(), oil('1L', 2), oil('2L')] });
  assert.deepEqual((await resolve([combo('duplicate', 2)])).physicalDemand, { mustardOil1L: 10 });
  assert.deepEqual((await resolve([combo('mixed', 1), combo('mixed', 2)])).physicalDemand, { ghee250: 3, mustardOil1L: 3 });
});
test('non-pipeline variant rejects missing stockBalances even when legacy units_in_stock exists, and works when packaged balance exists', async () => {
  const unmigrated = await resolve([product('tea', 'regular')]);
  const resMissing = await available(unmigrated);
  assert.equal(resMissing.ok, false);
  assert.equal(resMissing.shortages[0].reason, 'missing_balance');

  put('stockBalances/variant__tea__regular', {
    kind: 'packaged_variant', productId: 'tea', variantId: 'regular', unit: 'units', quantity: 6,
  });
  const okAvail = await available(unmigrated);
  assert.equal(okAvail.ok, true);
  assert.equal(okAvail.changes[0].item, 'variant__tea__regular');
  const evidence = await pending('tea1', [product('tea', 'regular', 2), combo('mixed', 1)]);
  assert.equal((await deduct('tea1', evidence)).ok, true);
  assert.equal(balance('variant__tea__regular'), 4);
  assert.equal(balance('ghee250'), 11);
  assert.equal(balance('mustardOil1L'), 19);
});
test('missing mapped variant document is rejected', async () => {
  records.delete('products/ghee/variants/250');
  await assert.rejects(resolve([ghee()]), { code: 'missing_variant' });
});
test('inactive, empty or missing combos fail closed', async () => {
  put('combos/bad', { status: 'draft', items: [ghee()] });
  await assert.rejects(resolve([combo('bad')]), { code: 'invalid_combo' });
  put('combos/bad', { items: [] });
  await assert.rejects(resolve([combo('bad')]), { code: 'invalid_combo' });
  await assert.rejects(resolve([combo('not-found')]), { code: 'invalid_combo' });
});
test('malformed or nested combo component fails closed', async () => {
  put('combos/bad', { items: [null] });
  await assert.rejects(resolve([combo('bad')]), { code: 'invalid_combo' });
  put('combos/bad', { items: [{ comboId: 'other', quantity: 1 }] });
  await assert.rejects(resolve([combo('bad')]), { code: 'invalid_combo' });
  put('combos/bad', { items: [ghee('250', 0)] });
  await assert.rejects(resolve([combo('bad')]), { code: 'invalid_quantity' });
  put('combos/bad', { items: [ghee('250', 1.5)] });
  await assert.rejects(resolve([combo('bad')]), { code: 'invalid_quantity' });
});
test('conflicting item metadata and unknown item types are rejected', async () => {
  await assert.rejects(resolve([{ itemType: 'product', comboId: 'mixed', productId: 'ghee', variantId: '250', quantity: 1 }]), { code: 'invalid_items' });
  await assert.rejects(resolve([{ itemType: 'combo', isCombo: false, comboId: 'mixed', quantity: 1 }]), { code: 'invalid_items' });
  await assert.rejects(resolve([{ productId: 'ghee', product_id: 'oil', variantId: '250', quantity: 1 }]), { code: 'invalid_items' });
  await assert.rejects(resolve([{ itemType: 'bundle', productId: 'ghee', variantId: '250', quantity: 1 }]), { code: 'invalid_items' });
});
test('invalid, zero, negative, fractional, nonnumeric and overflowing quantities rejected', async () => {
  for (const amount of [0, -1, 1.5, '2', NaN, Infinity, null, undefined, {}, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(resolve([{ productId: 'oil', variantId: '1L', quantity: amount }]), { code: 'invalid_quantity' });
  }
  await assert.rejects(resolve([oil('3L', Number.MAX_SAFE_INTEGER)]), { code: 'invalid_quantity' });
  await assert.rejects(resolve([oil('1L', Number.MAX_SAFE_INTEGER), oil()]), { code: 'invalid_quantity' });
  await assert.rejects(resolve([combo('other', Number.MAX_SAFE_INTEGER)]), { code: 'invalid_quantity' });
});
test('sufficient and exact availability are read-only', async () => {
  const before = stockState();
  assert.equal((await available(await resolve(mixedItems()))).ok, true);
  const exact = await available(await resolve([oil('1L', 20)]));
  assert.equal(exact.ok, true); assert.equal(exact.changes[0].after, 0); assert.deepEqual(stockState(), before);
});
test('insufficient, zero, missing and corrupt packed balances return structured shortages', async () => {
  const snapshot = await resolve([ghee('250', 13), oil('1L', 21)]);
  let result = await available(snapshot);
  assert.equal(result.ok, false); assert.equal(result.shortages.length, 2);
  put('stockBalances/ghee250', { unit: 'bottles', quantity: 0 }); records.delete('stockBalances/mustardOil1L');
  result = await available(snapshot);
  assert.deepEqual(result.shortages.map(s => [s.reason, s.available]), [['insufficient_stock', 0], ['missing_balance', null]]);
  put('stockBalances/mustardOil1L', { unit: 'mL', quantity: 999 });
  assert.equal((await available(snapshot)).shortages[1].reason, 'invalid_balance');
  assert.equal(movementCount(), 0);
});
test('tampered demand is rejected and does not write stock', async () => {
  const snapshot = await resolve([ghee()]); snapshot.physicalDemand.ghee250 = 2;
  await assert.rejects(available(snapshot), { code: 'invalid_snapshot' }); assert.equal(balance('ghee250'), 12);
});
test('missing mapping and missing projection during availability check perform zero writes', async () => {
  const snapshot = await resolve([oil()]);
  const before = stockState();
  const path = 'products/oil/variants/1L';
  const mapping = mappings.get(path);
  mappings.delete(path);
  try {
    const missingMap = await available(snapshot);
    assert.equal(missingMap.ok, false);
    assert.equal(missingMap.shortages[0].reason, 'mapping_changed');
    assert.equal(missingMap.shortages[0].variantPath, path);
    assert.deepEqual(stockState(), before);
  } finally {
    mappings.set(path, mapping);
  }
  records.delete('products/oil/variants/2L');
  const missingProj = await available(snapshot);
  assert.equal(missingProj.ok, false);
  assert.equal(missingProj.shortages[0].reason, 'missing_projection');
  assert.equal(movementCount(), 0);
});
test('successful single physical stock deduction writes existing sale movement and paid marker', async () => {
  const evidence = await pending('one', [ghee('100', 2)]);
  assert.equal((await deduct('one', evidence)).ok, true); assert.equal(balance('ghee100'), 6);
  const order = value('orders/one'); assert.equal(order.stockDeductionStatus, 'deducted'); assert.equal(order.status, 'Placed');
  assert.equal(order.payment_status, 'Paid'); assert.equal(order.orderNumber, 'UVone'); assert.equal(movementCount(), 1);
  assert.deepEqual(order.stockDeduction, { warehouse: { ghee100: 2 }, variants: [] });
  assert.equal(value('paymentIndex/pay_one').orderId, 'one');
});
test('successful deduction of multiple standalone variants updates all balances atomically', async () => {
  const evidence = await pending('multi', [ghee('100', 2), ghee('250', 3), oil('2L', 2)]);
  evidence.payment.order_id = 'order_multi';
  assert.equal((await deduct('multi', evidence)).ok, true);
  assert.equal(balance('ghee100'), 6);
  assert.equal(balance('ghee250'), 9);
  assert.equal(balance('mustardOil1L'), 16);
  assert.equal(value('orders/multi').razorpay_order_id, 'order_multi');
  assert.equal(value('paymentIntents/intent-multi').razorpayOrderId, 'order_multi');
});
test('mixed sale deducts only final packed stock, preserves original combo and projects aliases', async () => {
  const items = mixedItems(); const evidence = await pending('mixed', items);
  const result = await deduct('mixed', evidence);
  assert.equal(result.ok, true); assert.equal(balance('ghee250'), 8); assert.equal(balance('mustardOil1L'), 15);
  assert.equal(value('combos/mixed').units_in_stock, 100); assert.equal(value('combos/other').units_in_stock, 44);
  assert.equal(balance('gheeBulk'), 10000); assert.equal(balance('mustardOilBulk'), 20000);
  assert.equal(value('products/oil/variants/1L').inStock, true);
  assert.equal(value('products/oil/variants/1L').stockStatus, 'in_stock');
  assert.equal(value('products/oil/variants/2L').inStock, true);
  assert.equal(value('products/oil/variants/3L').inStock, true);
  assert.equal(value('products/oil/variants/1L').units_in_stock, 99);
  assert.equal(value('products/oil/variants/2L').units_in_stock, 99);
  assert.equal(value('products/oil/variants/3L').units_in_stock, 99);
  assert.deepEqual(value('orders/mixed').items, items); assert.equal(value('stockMovements/sale-mixed').changes.length, 2);
});
test('paid shortage writes capture and incident, but absolutely no stock or movement writes', async () => {
  const evidence = await pending('short', mixedItems()); put('stockBalances/mustardOil1L', { unit: 'bottles', quantity: 4 });
  const before = stockState(); const result = await deduct('short', evidence);
  assert.equal(result.reconciliationRequired, true); assert.equal(result.code, 'stock_review'); assert.deepEqual(stockState(), before);
  const order = value('orders/short'); assert.equal(order.status, 'Payment Review'); assert.equal(order.payment_status, 'Paid');
  assert.equal(order.stockDeductionStatus, 'review'); assert.equal(order.stockDeduction, undefined);
  assert.equal(value('paymentIndex/pay_short').orderId, 'short'); assert.equal(incidentCount(), 1);
  assert.equal(value('paymentIntents/intent-short').razorpayPaymentId, 'pay_short');
  put('stockBalances/mustardOil1L', { unit: 'bottles', quantity: 20 });
  const second = await deduct('short', evidence); assert.equal(second.replayed, true); assert.equal(movementCount(), 0); assert.equal(incidentCount(), 1);
});
test('missing or changed mapping on capture records review instead of legacy fallback', async () => {
  const evidence = await pending('changed', [ghee(), oil()]);
  const path = 'products/oil/variants/1L'; const mapping = mappings.get(path); mappings.delete(path);
  try { assert.equal((await deduct('changed', evidence)).code, 'stock_review'); assert.equal(balance('ghee250'), 12); assert.equal(movementCount(), 0); }
  finally { mappings.set(path, mapping); }
});
test('missing projection at capture prevents partial deductions', async () => {
  const evidence = await pending('projection', [oil()]); records.delete('products/oil/variants/2L');
  assert.equal((await deduct('projection', evidence)).shortages[0].reason, 'missing_projection');
  assert.equal(balance('mustardOil1L'), 20); assert.equal(movementCount(), 0);
});
test('all-or-nothing deduction leaves sufficient first variant untouched when second variant is short', async () => {
  const evidence = await pending('partial', [ghee('100', 2), oil('3L', 7)]);
  const result = await deduct('partial', evidence);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'stock_review');
  assert.equal(result.reconciliationRequired, true);
  assert.equal(balance('ghee100'), 8);
  assert.equal(balance('mustardOil1L'), 20);
  assert.equal(movementCount(), 0);
  assert.equal(value('orders/partial').status, 'Payment Review');
});
test('payment status from the order or frontend alone is never sufficient', async () => {
  const evidence = await pending('unpaid', [ghee()], { payment_status: 'Paid' });
  assert.equal((await deduct('unpaid', { ...evidence, captureVerified: false })).code, 'payment_not_verified');
  assert.equal((await deduct('unpaid', { ...evidence, payment: { ...evidence.payment, status: 'authorized' } })).code, 'payment_not_verified');
  assert.equal((await deduct('unpaid', { ...evidence, payment: { ...evidence.payment, captured: false } })).code, 'payment_not_verified');
  assert.equal(movementCount(), 0); assert.equal(balance('ghee250'), 12);
});
test('wrong amount, link, currency, source, terminal link state and closed order reject deductions', async () => {
  const evidence = await pending('invalid', [ghee()]);
  assert.equal((await deduct('invalid', { ...evidence, payment: { ...evidence.payment, amount: 1 } })).code, 'payment_order_mismatch');
  assert.equal((await deduct('invalid', { ...evidence, providerLinkId: 'plink_wrong' })).code, 'payment_order_mismatch');
  assert.equal((await deduct('invalid', { ...evidence, payment: { ...evidence.payment, currency: 'USD' } })).code, 'payment_not_verified');
  const order = value('orders/invalid'); put('orders/invalid', { ...order, orderSource: 'storefront' });
  assert.equal((await deduct('invalid', evidence)).code, 'payment_order_mismatch');
  put('orders/invalid', { ...order, paymentLink: { ...order.paymentLink, state: 'CANCELLED' } });
  assert.equal((await deduct('invalid', evidence)).code, 'order_not_eligible');
  put('orders/invalid', { ...order, status: 'Cancelled' });
  assert.equal((await deduct('invalid', evidence)).code, 'order_not_eligible'); assert.equal(balance('ghee250'), 12);
});
test('changed order items or tampered snapshot enters captured review, never recalculates demand', async () => {
  const evidence = await pending('tamper', [ghee()]); const order = value('orders/tamper'); order.items = [ghee('250', 2)]; put('orders/tamper', order);
  assert.equal((await deduct('tamper', evidence)).code, 'stock_review'); assert.equal(balance('ghee250'), 12);
});
test('edited or deleted combo recipe after quote uses original frozen physical demand', async () => {
  const evidenceDeleted = await pending('recipeDeleted', [combo('mixed', 2)]);
  records.delete('combos/mixed');
  assert.equal((await deduct('recipeDeleted', evidenceDeleted)).ok, true);
  assert.equal(balance('ghee250'), 10); assert.equal(balance('mustardOil1L'), 18);
  assert.deepEqual(value('orders/recipeDeleted').items, [combo('mixed', 2)]);

  const evidenceEdited = await pending('recipeEdited', [combo('other', 1)]);
  put('combos/other', { status: 'active', units_in_stock: 10, items: [ghee('500', 4)] });
  assert.equal((await deduct('recipeEdited', evidenceEdited)).ok, true);
  assert.equal(balance('ghee250'), 8);
  assert.equal(balance('mustardOil1L'), 16);
  assert.equal(balance('ghee500'), 9);
});
test('duplicate payment returns idempotent success; different captured identity is rejected', async () => {
  const evidence = await pending('dup', [oil('1L', 2)]); await deduct('dup', evidence);
  const before = stockState(); assert.equal((await deduct('dup', evidence)).replayed, true); assert.deepEqual(stockState(), before);
  assert.equal((await deduct('dup', { ...evidence, payment: { ...evidence.payment, id: 'pay_other' } })).code, 'conflicting_payment');
});
test('same payment cannot be assigned to another order', async () => {
  const first = await pending('first', [oil()]); const second = await pending('second', [oil()]); await deduct('first', first);
  assert.equal((await deduct('second', { ...second, payment: first.payment })).code, 'payment_already_associated'); assert.equal(balance('mustardOil1L'), 19);
});
test('legacy sale movement collision fails closed', async () => {
  const evidence = await pending('collision', [ghee()]); put('stockMovements/sale-collision', { type: 'sale', source: { orderId: 'collision' } });
  assert.equal((await deduct('collision', evidence)).code, 'order_not_eligible'); assert.equal(balance('ghee250'), 12);
});
test('concurrent competing orders retry and only one uses last physical units', async () => {
  const first = await pending('race1', [oil('1L', 15)]); const second = await pending('race2', [oil('1L', 15)]);
  const results = await Promise.all([deduct('race1', first), deduct('race2', second)]);
  assert.equal(results.filter(result => result.ok).length, 1); assert.equal(results.filter(result => result.reconciliationRequired).length, 1);
  assert.ok(retries > 0, 'optimistic transaction conflict must actually retry'); assert.equal(balance('mustardOil1L'), 5); assert.equal(movementCount(), 1);
});
test('concurrent duplicate captures and forced retries produce exactly one movement', async () => {
  const evidence = await pending('raceDup', [oil('3L')]); forceRetry = true;
  const results = await Promise.all([deduct('raceDup', evidence), deduct('raceDup', evidence)]);
  assert.equal(results.filter(result => result.ok).length, 2); assert.equal(results.filter(result => result.replayed).length, 1);
  assert.ok(retries >= 1); assert.equal(balance('mustardOil1L'), 17); assert.equal(movementCount(), 1);
});
test('write failure rolls back every balance, sale and payment marker; retry can succeed', async () => {
  const evidence = await pending('failure', mixedItems()); const before = stockState(); abortWrite = 'stockBalances/mustardOil1L';
  await assert.rejects(deduct('failure', evidence), /simulated write failure/); assert.deepEqual(stockState(), before);
  assert.equal(value('orders/failure').stockDeductionStatus, 'pending'); assert.equal(value('paymentIndex/pay_failure'), undefined);
  abortWrite = null; assert.equal((await deduct('failure', evidence)).ok, true); assert.equal(movementCount(), 1);
});
