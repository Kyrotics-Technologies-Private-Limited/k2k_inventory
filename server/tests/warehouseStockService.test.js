const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';

const { db } = require('../firebase/firebase-config');
delete process.env.WAREHOUSE_VARIANTS;
const { automaticReceiptMaterial, getBalances, getMovements, getOilCakeSales, postMovement, updateOilCakeSale } = require('../services/warehouseStockService');

const records = new Map();
beforeEach(() => records.clear());
db.doc = key => ({ id: key.split('/').at(-1), key });
db.collection = name => ({ doc: id => ({ id, key: `${name}/${id}` }) });

function read({ id, key }) {
  return { id, exists: records.has(key), data: () => records.get(key) };
}

db.runTransaction = async callback => {
  const writes = new Map();
  const result = await callback({
    get: async ref => read(ref),
    getAll: async (...refs) => refs.map(read),
    set: (ref, data) => writes.set(ref.key, data),
    update: (ref, data) => {
      assert.equal(records.has(ref.key), true);
      writes.set(ref.key, { ...records.get(ref.key), ...data });
    },
    create: (ref, data) => {
      assert.equal(records.has(ref.key), false);
      writes.set(ref.key, data);
    },
  });
  for (const [key, data] of writes) records.set(key, data);
  return result;
};

test('a procurement line posts once and packing changes both balances', async () => {
  records.set('procurements/ghee-receipt', { vendorId: 'vendor', quantity: 4, unit: 'kg' });
  const receipt = {
    type: 'receipt', procurementId: 'ghee-receipt', material: 'ghee',
    conversion: { method: 'measured', millilitres: 4200 },
  };
  await postMovement(receipt, 'admin');
  const retry = await postMovement({ ...receipt, line: 0 }, 'admin');
  assert.equal(retry.replayed, true);
  await assert.rejects(postMovement({ ...receipt, material: 'mustardSeed' }, 'admin'), { status: 409 });

  const packing = { type: 'packing', operationId: 'packing-1', counts: { ghee250: 12 } };
  await postMovement(packing, 'admin');
  assert.equal((await postMovement(packing, 'admin')).replayed, true);
  assert.equal(records.get('stockBalances/gheeBulk').quantity, 1200);
  assert.equal(records.get('stockBalances/ghee250').quantity, 12);

  await postMovement({
    type: 'packing', operationId: 'packing-mixed', counts: { ghee100: 2, ghee500: 2 },
  }, 'admin');
  assert.equal(records.get('stockBalances/gheeBulk').quantity, 0);
  assert.equal(records.get('stockBalances/ghee100').quantity, 2);
  assert.equal(records.get('stockBalances/ghee500').quantity, 2);

  const before = [...records.entries()];
  await assert.rejects(postMovement({
    type: 'packing', operationId: 'packing-2', counts: { ghee100: 1, ghee250: 1, ghee500: 3 },
  }, 'admin'), { status: 409 });
  assert.deepEqual([...records.entries()], before);
});

test('ghee receiving uses the selected kg line and records the rounded conversion', async () => {
  records.set('procurements/mixed-receipt', {
    vendorId: 'vendor',
    items: [
      { product: 'Other product', quantity: 100, unit: 'pieces' },
      { product: 'Ghee', quantity: 3.125, unit: 'kg' },
    ],
  });
  const receipt = {
    type: 'receipt', material: 'ghee', procurementId: 'mixed-receipt', line: 1,
    conversion: { method: 'factor', millilitresPerKg: 1091 },
  };
  await assert.rejects(postMovement({ ...receipt, line: 0 }, 'admin'), { status: 400 });
  await assert.rejects(postMovement({
    ...receipt, conversion: { method: 'factor', millilitresPerKg: 0 },
  }, 'admin'), { status: 400 });
  const { id } = await postMovement(receipt, 'admin');
  const movement = records.get(`stockMovements/${id}`);
  assert.deepEqual(movement.source, { procurementId: 'mixed-receipt', line: 1, vendorId: 'vendor' });
  assert.equal(movement.details.receivedKg, 3.125);
  assert.equal(movement.details.conversion.millilitres, 3409);
  assert.equal(records.get('stockBalances/gheeBulk').quantity, 3409);
});

test('a new ghee procurement and its automatic conversion share a transaction', async () => {
  const record = { vendorId: 'vendor', items: [{ product: 'Home Made Desi Cow Ghee', quantity: 100, unit: 'kg' }] };
  const input = { type: 'receipt', material: 'ghee', procurementId: 'automatic-ghee' };
  await db.runTransaction(async transaction => {
    await postMovement(input, 'admin', transaction, record);
    transaction.create(db.collection('procurements').doc(input.procurementId), record);
  });
  assert.equal(records.get('stockBalances/gheeBulk').quantity, 109890);
  assert.equal((await postMovement(input, 'admin')).replayed, true);
});

test('balances report 910 grams per litre for both ghee and mustard oil bulk stock', async t => {
  t.mock.method(db, 'collection', () => ({ get: async () => ({ docs: [] }) }));
  const balances = await getBalances();
  assert.equal(balances.find(entry => entry.item === 'gheeBulk')?.gramsPerLitre, 910);
  assert.equal(balances.find(entry => entry.item === 'mustardOilBulk')?.gramsPerLitre, 910);
});

test('mustard oil production defaults to 910 grams per litre and accepts operationId without lotId', async () => {
  records.set('stockBalances/mustardSeed', { quantity: 50000 });
  const result = await postMovement({
    type: 'production', operationId: 'op-prod-1', productionDate: '2026-12-14',
    seedGrams: 50000, oilGrams: 9100, cakeGrams: 38000,
  }, 'admin');
  assert.equal(records.get('stockBalances/mustardOilBulk').quantity, 10000);
  assert.equal(records.get(`stockMovements/${result.id}`).source, null);
  assert.equal((await postMovement({
    type: 'production', operationId: 'op-prod-1', productionDate: '2026-12-14',
    seedGrams: 50000, oilGrams: 9100, cakeGrams: 38000,
  }, 'admin')).replayed, true);
});

test('a production lot records the date only and yields and reverses only once', async () => {
  records.set('stockBalances/mustardSeed', { quantity: 50000 });
  const lot = {
    type: 'production', lotId: 'lot-1', productionDate: '2026-12-10',
    seedGrams: 50000, oilGrams: 14000, cakeGrams: 34000,
    conversion: { method: 'factor', millilitresPerKg: 1100 },
  };
  const { id } = await postMovement(lot, 'admin');
  const movement = records.get(`stockMovements/${id}`);
  assert.equal(movement.details.productionDate, '2026-12-10');
  assert.equal(movement.details.producedAt.toDate().toISOString(), '2026-12-09T18:30:00.000Z');
  assert.ok(movement.postedAt);
  assert.equal(movement.details.oilGrams, 14000);
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 0);
  assert.equal(records.get('stockBalances/mustardOilBulk').quantity, 15400);
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 34000);
  assert.equal((await postMovement(lot, 'admin')).replayed, true);

  const reversal = { type: 'reversal', movementId: id, reason: 'Correct batch entry' };
  await postMovement(reversal, 'admin');
  assert.equal((await postMovement(reversal, 'admin')).replayed, true);
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 50000);
  assert.equal(records.get('stockBalances/mustardOilBulk').quantity, 0);
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 0);
});

test('production rejects invalid date-only values and normalizes legacy timestamps to the IST calendar date', async () => {
  records.set('stockBalances/mustardSeed', { quantity: 50000 });
  const lot = { type: 'production', operationId: 'date-validation', seedGrams: 1000, oilGrams: 100, cakeGrams: 800 };
  for (const productionDate of ['2026-02-30', '2026-12-10T08:00+05:30', '']) {
    await assert.rejects(postMovement({ ...lot, productionDate }, 'admin'), { status: 400 });
  }
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 50000);
  const { id } = await postMovement({ ...lot, producedAt: '2026-12-09T21:00:00Z' }, 'admin');
  const details = records.get(`stockMovements/${id}`).details;
  assert.equal(details.productionDate, '2026-12-10');
  assert.equal(details.producedAt.toDate().toISOString(), '2026-12-09T18:30:00.000Z');
});

test('mustard seed receipt, production, and packing update the oil pipeline', async () => {
  const item = { product: 'Black Mustard Seeds', quantity: 30, unit: 'kg' };
  const record = { vendorId: 'vendor', items: [item] };
  const material = automaticReceiptMaterial(item);
  assert.equal(material, 'mustardSeed');
  assert.equal(automaticReceiptMaterial({ ...item, product: 'Mustard Seed Oil' }), null);
  assert.equal(automaticReceiptMaterial({ ...item, unit: 'pieces' }), null);
  const input = { type: 'receipt', material, procurementId: 'mustard-seed' };
  await db.runTransaction(async transaction => {
    await postMovement(input, 'admin', transaction, record);
    transaction.create(db.collection('procurements').doc(input.procurementId), record);
  });
  assert.equal((await postMovement(input, 'admin')).replayed, true);
  const yellow = { product: 'Yellow Mustard Seed', quantity: 20, unit: 'kg' };
  assert.equal(automaticReceiptMaterial(yellow), material);
  await postMovement({ type: 'receipt', material, procurementId: 'yellow-mustard-seed' }, 'admin', undefined, { items: [yellow] });
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 50000);
  const lot = {
    type: 'production', lotId: 'oil-packing-lot', producedAt: '2026-12-10T00:10+05:30',
    seedGrams: 40000, oilGrams: 13000, cakeGrams: 25000,
    conversion: { method: 'measured', millilitres: 15000 },
  };
  await postMovement(lot, 'admin');
  const before = [...records.entries()];
  await assert.rejects(postMovement({ ...lot, lotId: 'insufficient-seed' }, 'admin'), { status: 409 });
  assert.deepEqual([...records.entries()], before);

  await postMovement({ type: 'packing', operationId: 'oil-pack', counts: { mustardOil1L: 12 } }, 'admin');
  assert.equal(records.get('stockBalances/mustardSeed').quantity, 10000);
  assert.equal(records.get('stockBalances/mustardOilBulk').quantity, 3000);
  assert.equal(records.get('stockBalances/mustardOil1L').quantity, 12);
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 25000);
});

test('production date history queries the complete IST day for new and historical lots', async t => {
  const filters = [];
  const orders = [];
  const query = {
    where(field, comparator, date) {
      filters.push([field, comparator, date.toISOString()]);
      return this;
    },
    orderBy(field, direction) {
      orders.push([field, direction]);
      return this;
    },
    limit: () => ({ get: async () => ({ docs: [] }) }),
  };
  t.mock.method(db, 'collection', () => query);
  assert.deepEqual(await getMovements(undefined, '2026-12-10'), { movements: [], nextCursor: null });
  assert.deepEqual(filters, [
    ['details.producedAt', '>=', '2026-12-09T18:30:00.000Z'],
    ['details.producedAt', '<', '2026-12-10T18:30:00.000Z'],
  ]);
  assert.deepEqual(orders.at(-1), ['details.producedAt', 'desc']);
  await assert.rejects(getMovements(undefined, '2026-02-30'), { status: 400 });
});

test('packaged stock adjustments update dynamic variant stockBalances without units_in_stock', async () => {
  records.set('products/prod-tea/variants/var-250g', { weight: '250g', price: 150, inStock: false });
  const addResult = await postMovement({
    type: 'adjustment',
    operationId: 'pkg-add-1',
    productId: 'prod-tea',
    variantId: 'var-250g',
    delta: 25,
    reason: 'Initial packaged batch',
  }, 'admin');
  assert.equal(addResult.replayed, false);
  assert.equal(records.get('stockBalances/variant__prod-tea__var-250g').quantity, 25);
  assert.equal(records.get('products/prod-tea/variants/var-250g').inStock, true);
  assert.equal(records.get('products/prod-tea/variants/var-250g').units_in_stock, undefined);

  const replay = await postMovement({
    type: 'adjustment',
    operationId: 'pkg-add-1',
    productId: 'prod-tea',
    variantId: 'var-250g',
    delta: 25,
    reason: 'Initial packaged batch',
  }, 'admin');
  assert.equal(replay.replayed, true);
  assert.equal(records.get('stockBalances/variant__prod-tea__var-250g').quantity, 25);

  await assert.rejects(postMovement({
    type: 'adjustment',
    operationId: 'pkg-over-deduct',
    productId: 'prod-tea',
    variantId: 'var-250g',
    delta: -30,
    reason: 'Invalid deduction',
  }, 'admin'), { status: 409 });
  assert.equal(records.get('stockBalances/variant__prod-tea__var-250g').quantity, 25);
});

test('getMovements supports IST postedAt date range, pipeline filtering, and cursor pagination', async t => {
  const filters = [];
  const allDocs = [
    { id: 'm5', data: () => ({ type: 'sale', changes: [{ item: 'ghee100', delta: -1 }] }) },
    { id: 'm4', data: () => ({ type: 'packing', changes: [{ item: 'ghee100', delta: 5 }] }) },
    { id: 'm3', data: () => ({ type: 'packing', changes: [{ item: 'mustardOil1L', delta: 3 }] }) },
    { id: 'm2', data: () => ({ type: 'adjustment', changes: [{ item: 'ghee250', delta: 2 }] }) },
    { id: 'm1', data: () => ({ type: 'packing', changes: [{ item: 'ghee500', delta: 1 }] }) },
  ];
  const makeQuery = (afterDoc, limitCount) => ({
    where(field, comparator, value) {
      filters.push([field, comparator, value.toISOString()]);
      return makeQuery(afterDoc, limitCount);
    },
    orderBy() { return makeQuery(afterDoc, limitCount); },
    startAfter(doc) { return makeQuery(doc, limitCount); },
    limit(n) { return makeQuery(afterDoc, n); },
    get: async () => {
      const startIdx = afterDoc ? allDocs.findIndex(d => d.id === afterDoc.id) + 1 : 0;
      return { docs: allDocs.slice(startIdx, startIdx + (limitCount || 50)) };
    },
  });
  t.mock.method(db, 'collection', () => ({
    doc: id => ({
      get: async () => {
        const found = allDocs.find(d => d.id === id);
        return found ? { id: found.id, exists: true, data: found.data } : { id, exists: false };
      },
    }),
    where(field, comparator, value) {
      filters.push([field, comparator, value.toISOString()]);
      return makeQuery(null, 50);
    },
    orderBy() { return makeQuery(null, 50); },
  }));

  const page1 = await getMovements(undefined, undefined, {
    startDate: '2026-12-01',
    endDate: '2026-12-10',
    limit: 2,
    pipeline: 'ghee',
  });
  assert.deepEqual(filters, [
    ['postedAt', '>=', '2026-11-30T18:30:00.000Z'],
    ['postedAt', '<', '2026-12-10T18:30:00.000Z'],
  ]);
  assert.deepEqual(page1.movements.map(m => m.id), ['m4', 'm2']);
  assert.equal(page1.nextCursor, 'm2');

  const page2 = await getMovements(page1.nextCursor, undefined, {
    startDate: '2026-12-01',
    endDate: '2026-12-10',
    limit: 2,
    pipeline: 'ghee',
  });
  assert.deepEqual(page2.movements.map(m => m.id), ['m1']);
  assert.equal(page2.nextCursor, null);

  await assert.rejects(
    getMovements(undefined, undefined, { startDate: '2026-12-15', endDate: '2026-12-10' }),
    { status: 400 },
  );
  await assert.rejects(
    getMovements(undefined, '2026-12-10', { startDate: '2026-12-01' }),
    { status: 400 },
  );
});

test('oilCakeSale reduces mustardOilCake balance, records buyer and payment status, and blocks overselling', async () => {
  records.set('stockBalances/mustardOilCake', { quantity: 50000 });

  const sale = await postMovement({
    type: 'oilCakeSale',
    operationId: 'cake-sale-1',
    saleDate: '2026-12-18',
    cakeGrams: 12500,
    pricePerKg: 32.5,
    totalPrice: 406.25,
    buyerName: '  Local dairy buyer  ',
    paymentStatus: 'Paid',
  }, 'admin');

  assert.equal(sale.replayed, false);
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 37500);
  const movement = records.get(`stockMovements/${sale.id}`);
  assert.equal(movement.type, 'oilCakeSale');
  assert.equal(movement.details.saleDate, '2026-12-18');
  assert.equal(movement.details.cakeGrams, 12500);
  assert.equal(movement.details.pricePerKg, 32.5);
  assert.equal(movement.details.totalPrice, 406.25);
  assert.equal(movement.details.buyerName, 'Local dairy buyer');
  assert.equal(movement.details.paymentStatus, 'Paid');

  const replay = await postMovement({
    type: 'oilCakeSale',
    operationId: 'cake-sale-1',
    saleDate: '2026-12-18',
    cakeGrams: 12500,
    pricePerKg: 32.5,
    totalPrice: 406.25,
    buyerName: '  Local dairy buyer  ',
    paymentStatus: 'Paid',
  }, 'admin');
  assert.equal(replay.replayed, true);
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 37500);

  await assert.rejects(postMovement({
    type: 'oilCakeSale',
    operationId: 'cake-sale-over',
    saleDate: '2026-12-18',
    cakeGrams: 40000,
    pricePerKg: 30,
    buyerName: 'Second buyer',
    paymentStatus: 'Non Paid',
  }, 'admin'), { status: 409 });
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 37500);
});

test('oil cake sale requires a buyer and valid payment status, and unpaid sales deduct stock normally', async () => {
  records.set('stockBalances/mustardOilCake', { quantity: 50000 });
  const sale = { type: 'oilCakeSale', operationId: 'unpaid-cake-sale', saleDate: '2026-12-18', cakeGrams: 10000, pricePerKg: 30, buyerName: 'Buyer', paymentStatus: 'Non Paid' };
  for (const changes of [{ buyerName: '' }, { buyerName: '   ' }, { buyerName: undefined }, { paymentStatus: 'Pending' }, { paymentStatus: undefined }]) {
    await assert.rejects(postMovement({ ...sale, ...changes }, 'admin'), { status: 400 });
  }
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 50000);
  const { id } = await postMovement(sale, 'admin');
  const details = records.get(`stockMovements/${id}`).details;
  assert.equal(details.paymentStatus, 'Non Paid');
  assert.equal(details.buyerName, 'Buyer');
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 40000);
});

test('getOilCakeSales filters by saleDate range, paginates, and exports all matching rows', async t => {
  const filters = [];
  const saleDocs = [
    { id: 's3', data: () => ({ type: 'oilCakeSale', details: { saleDate: '2026-12-18', cakeGrams: 10000, pricePerKg: 32, totalPrice: 320 } }) },
    { id: 's2', data: () => ({ type: 'oilCakeSale', details: { saleDate: '2026-12-15', cakeGrams: 20000, pricePerKg: 30, totalPrice: 600 } }) },
    { id: 's1', data: () => ({ type: 'oilCakeSale', details: { saleDate: '2026-12-10', cakeGrams: 15000, pricePerKg: 28, totalPrice: 420 } }) },
  ];
  const makeQuery = (afterDoc, limitCount) => ({
    where(field, comparator, value) {
      filters.push([field, comparator, value]);
      return makeQuery(afterDoc, limitCount);
    },
    orderBy() { return makeQuery(afterDoc, limitCount); },
    startAfter(doc) { return makeQuery(doc, limitCount); },
    limit(n) { return makeQuery(afterDoc, n); },
    get: async () => {
      const startIdx = afterDoc ? saleDocs.findIndex(d => d.id === afterDoc.id) + 1 : 0;
      return { docs: limitCount ? saleDocs.slice(startIdx, startIdx + limitCount) : saleDocs.slice(startIdx) };
    },
  });
  t.mock.method(db, 'collection', () => ({
    doc: id => ({
      get: async () => {
        const found = saleDocs.find(d => d.id === id);
        return found ? { id: found.id, exists: true, data: found.data } : { id, exists: false };
      },
    }),
    where(field, comparator, value) {
      filters.push([field, comparator, value]);
      return makeQuery(null, 0);
    },
    orderBy() { return makeQuery(null, 0); },
  }));

  const page1 = await getOilCakeSales({ startDate: '2026-12-10', endDate: '2026-12-18', limit: 2 });
  assert.deepEqual(filters, [
    ['details.saleDate', '>=', '2026-12-10'],
    ['details.saleDate', '<=', '2026-12-18'],
  ]);
  assert.deepEqual(page1.sales.map(s => s.id), ['s3', 's2']);
  assert.equal(page1.nextCursor, 's2');

  const page2 = await getOilCakeSales({ after: page1.nextCursor, startDate: '2026-12-10', endDate: '2026-12-18', limit: 2 });
  assert.deepEqual(page2.sales.map(s => s.id), ['s1']);
  assert.equal(page2.nextCursor, null);

  const exported = await getOilCakeSales({ startDate: '2026-12-10', endDate: '2026-12-18', exportAll: true });
  assert.deepEqual(exported.sales.map(s => s.id), ['s3', 's2', 's1']);
  assert.equal(exported.nextCursor, null);

  await assert.rejects(getOilCakeSales({ startDate: '2026-12-18', endDate: '2026-12-10' }), { status: 400 });
});

test('updateOilCakeSale edits sale details and adjusts mustardOilCake balance by quantity delta', async () => {
  records.set('stockBalances/mustardOilCake', { unit: 'g', quantity: 50000 });
  const created = await postMovement({
    type: 'oilCakeSale',
    operationId: 'cake-edit-1',
    saleDate: '2026-12-15',
    cakeGrams: 15000,
    pricePerKg: 30,
    totalPrice: 450,
    buyerName: 'Ramesh',
    buyerPhone: '9876543210',
    paymentStatus: 'Non Paid',
  }, 'admin');
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 35000);

  // Edit without changing quantity: balance stays 35000, buyerPhone cleared, status changed to Paid.
  const sameQty = await updateOilCakeSale(created.id, {
    saleDate: '2026-12-16',
    cakeGrams: 15000,
    pricePerKg: 32,
    totalPrice: 480,
    buyerName: 'Ramesh Kumar',
    buyerPhone: '',
    paymentStatus: 'Paid',
  }, 'editor-1');
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 35000);
  assert.equal(sameQty.details.buyerName, 'Ramesh Kumar');
  assert.equal(sameQty.details.paymentStatus, 'Paid');
  assert.equal('buyerPhone' in sameQty.details, false);

  // Increase quantity from 15kg to 25kg: deducts additional 10kg (balance -> 25000).
  await updateOilCakeSale(created.id, {
    saleDate: '2026-12-16',
    cakeGrams: 25000,
    pricePerKg: 32,
    totalPrice: 800,
    buyerName: 'Ramesh Kumar',
    paymentStatus: 'Paid',
  }, 'editor-1');
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 25000);
  assert.equal(records.get(`stockMovements/${created.id}`).changes[0].delta, -25000);

  // Decrease quantity from 25kg to 10kg: restores 15kg (balance -> 40000).
  await updateOilCakeSale(created.id, {
    saleDate: '2026-12-16',
    cakeGrams: 10000,
    pricePerKg: 32,
    totalPrice: 320,
    buyerName: 'Ramesh Kumar',
    paymentStatus: 'Paid',
  }, 'editor-1');
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 40000);

  // Overselling beyond available + existing (40kg + 10kg = 50kg) is rejected with 409.
  await assert.rejects(updateOilCakeSale(created.id, {
    saleDate: '2026-12-16',
    cakeGrams: 55000,
    pricePerKg: 32,
    totalPrice: 1760,
    buyerName: 'Ramesh Kumar',
    paymentStatus: 'Paid',
  }, 'editor-1'), { status: 409 });
  assert.equal(records.get('stockBalances/mustardOilCake').quantity, 40000);

  // Non-existent sale throws 404.
  await assert.rejects(updateOilCakeSale('missing-id', {
    saleDate: '2026-12-16',
    cakeGrams: 10000,
    pricePerKg: 32,
    totalPrice: 320,
    buyerName: 'Ramesh Kumar',
    paymentStatus: 'Paid',
  }, 'editor-1'), { status: 404 });

  // Reversed sale throws 409.
  await postMovement({ type: 'reversal', movementId: created.id, reason: 'Cancelled' }, 'admin');
  await assert.rejects(updateOilCakeSale(created.id, {
    saleDate: '2026-12-16',
    cakeGrams: 10000,
    pricePerKg: 32,
    totalPrice: 320,
    buyerName: 'Ramesh Kumar',
    paymentStatus: 'Paid',
  }, 'editor-1'), { status: 409 });
});
