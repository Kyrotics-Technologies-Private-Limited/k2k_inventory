// Testing only. Dry run by default. Re-running also verifies all mappings.
process.env.APP_ENV = 'testing';
require('../env');
const { db } = require('../firebase/firebase-config');
const { availableOrderNumber } = require('../services/orderNumber');
const assert = require('node:assert/strict');

async function run() {
  const apply = process.argv.includes('--apply');
  const orders = db.collection('orders');
  const numbers = db.collection('orderNumbers');
  const [snapshot, index] = await Promise.all([
    orders.select('orderNumber').get(), numbers.select('orderId').get(),
  ]);
  const mappings = new Map(index.docs.map(d => [d.id, d.get('orderId')]));
  const pending = [];
  for (const doc of snapshot.docs) {
    const value = doc.get('orderNumber');
    if (value == null) pending.push(doc.ref);
    else {
      assert.match(value, /^UV\d{9}$/);
      assert.equal(mappings.get(value), doc.id, 'Order number mapping conflict');
      mappings.delete(value);
    }
  }
  assert.equal(mappings.size, 0, 'Unexpected order number reservations');
  console.log({ apply, orders: snapshot.size, verified: index.size, missing: pending.length });
  if (!apply) return;
  for (let i = 0; i < pending.length; i += 6) {
    await Promise.all(pending.slice(i, i + 6).map(ref => db.runTransaction(async tx => {
      const doc = await tx.get(ref);
      if (!doc.exists || doc.get('orderNumber') != null) return;
      const number = await availableOrderNumber(db, tx);
      tx.set(number, { orderId: ref.id });
      tx.update(ref, { orderNumber: number.id });
    })));
  }
  console.log('Backfill complete');
}

run().catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(() => db.terminate());
