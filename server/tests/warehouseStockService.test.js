const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

process.env.APP_ENV = 'testing';
process.env.FIREBASE_PROJECT_ID = 'univillage-testing-a640c';

const { db } = require('../firebase/firebase-config');
const { automaticReceiptMaterial, getBalances, getMovements, postMovement } = require('../services/warehouseStockService');

const records = new Map();
beforeEach(() => records.clear());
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
    type: 'production', operationId: 'op-prod-1', producedAt: '2026-12-14T08:00+05:30',
    seedGrams: 50000, oilGrams: 9100, cakeGrams: 38000,
  }, 'admin');
  assert.equal(records.get('stockBalances/mustardOilBulk').quantity, 10000);
  assert.equal(records.get(`stockMovements/${result.id}`).source, null);
  assert.equal((await postMovement({
    type: 'production', operationId: 'op-prod-1', producedAt: '2026-12-14T08:00+05:30',
    seedGrams: 50000, oilGrams: 9100, cakeGrams: 38000,
  }, 'admin')).replayed, true);
});

test('a production lot records actual time and yields and reverses only once', async () => {
  records.set('stockBalances/mustardSeed', { quantity: 50000 });
  const lot = {
    type: 'production', lotId: 'lot-1', producedAt: '2026-12-10T08:00:00+05:30',
    seedGrams: 50000, oilGrams: 14000, cakeGrams: 34000,
    conversion: { method: 'factor', millilitresPerKg: 1100 },
  };
  const { id } = await postMovement(lot, 'admin');
  const movement = records.get(`stockMovements/${id}`);
  assert.equal(movement.details.producedAt.toDate().toISOString(), '2026-12-10T02:30:00.000Z');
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

test('mustard seed receipt, production, and packing update the oil pipeline', async () => {
  const item = { product: 'Black Mustard Seeds', quantity: 50, unit: 'kg' };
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

test('production date history queries the complete IST day by actual production time', async t => {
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
