const assert = require('node:assert/strict');

const BATCHES = 'membershipCouponBatches';
const COUPONS = 'membershipCoupons';
const LOOKUP = 'membershipCouponLookup';

async function migrateBatch(db, batchId) {
  const batch = db.collection(BATCHES).doc(batchId);
  const legacy = db.collection(COUPONS).where('batchId', '==', batchId);
  return db.runTransaction(async tx => {
    const parent = await tx.get(batch);
    assert.ok(parent.exists, 'Missing coupon batch');
    if (parent.data().couponStorage === 'nested') return 0;
    const { docs } = await tx.get(legacy);
    assert.ok(docs.length <= 100, 'Batch exceeds the supported migration size');
    const seen = new Set();
    for (const doc of docs) {
      const coupon = doc.data();
      assert.match(coupon.codeHash ?? '', /^[a-f0-9]{64}$/, 'Coupon hash missing or invalid');
      assert.ok(!seen.has(coupon.codeHash), 'Duplicate coupon hash');
      assert.ok(['active', 'disabled', 'redeemed', 'expired'].includes(coupon.status), 'Invalid legacy coupon status');
      seen.add(coupon.codeHash);
    }
    for (const doc of docs) {
      const coupon = doc.data();
      tx.create(batch.collection(COUPONS).doc(doc.id), coupon);
      tx.create(db.collection(LOOKUP).doc(coupon.codeHash), { batchId, couponId: doc.id });
      tx.update(doc.ref, { status: 'migrated', migrationOriginalStatus: coupon.status });
    }
    tx.update(batch, { couponStorage: 'nested' });
    return docs.length;
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--apply')) {
    throw new Error('Usage: node scripts/nestMembershipCoupons.js [--apply <testing-project-id>]');
  }
  process.env.APP_ENV ||= 'testing';
  const { appEnv, projectId } = require('../env');
  assert.equal(appEnv, 'testing', 'This migration is limited to the testing project.');
  if (args.length) assert.equal(projectId, args[1], 'Expected the exact testing project ID.');
  const { db } = require('../firebase/firebase-config');
  const [batches, coupons] = await Promise.all([db.collection(BATCHES).get(), db.collection(COUPONS).get()]);
  const byId = new Map(batches.docs.map(doc => [doc.id, doc]));
  const pending = coupons.docs.filter(doc => doc.data().status !== 'migrated');
  const orphans = pending.filter(doc => !byId.has(doc.data().batchId));
  const inconsistent = pending.filter(doc => byId.get(doc.data().batchId)?.data().couponStorage === 'nested');
  const targets = batches.docs.filter(doc => doc.data().couponStorage !== 'nested');
  console.log(JSON.stringify({
    projectId, pendingCoupons: pending.length, pendingBatches: targets.length,
    orphanedCoupons: orphans.length, legacyCouponsInNestedBatches: inconsistent.length,
  }));
  if (!args.length) return;
  assert.equal(orphans.length + inconsistent.length, 0, 'Resolve inconsistent batch linkage before applying.');
  let migrated = 0;
  for (const batch of targets) migrated += await migrateBatch(db, batch.id);
  console.log(JSON.stringify({ migratedCoupons: migrated, migratedBatches: targets.length }));
}

if (require.main === module) main().catch(error => {
  console.error(error.code ?? error.message);
  process.exitCode = 1;
});
module.exports = { migrateBatch };
