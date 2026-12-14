const { codeHash, generateCouponCodes, couponStatus, encryptCouponCode } = require('../services/membershipCouponService');

function isLegacy(doc, now) {
  const coupon = doc.data();
  return couponStatus(coupon, now) === 'active' &&
    typeof coupon.codeHash === 'string' && !coupon.encryptedCode;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--apply')) {
    throw new Error('Usage: node scripts/shortenMembershipCoupons.js [--apply <testing-project-id>]');
  }
  if (!process.env.APP_ENV) process.env.APP_ENV = 'testing';
  const { appEnv, projectId } = require('../env');
  if (appEnv !== 'testing') throw new Error('This migration is restricted to the testing environment.');
  const apply = args[0] === '--apply';
  if (apply && args[1] !== projectId) throw new Error('Apply requires the exact testing project ID.');

  const { db } = require('../firebase/firebase-config');
  const coupons = db.collection('membershipCoupons');
  const batches = db.collection('membershipCouponBatches');
  const counter = db.collection('counters').doc('membershipCouponBatch');
  const now = new Date();
  const snapshot = await coupons.get();
  const grouped = new Map();
  let missingBatch = 0;
  for (const doc of snapshot.docs) {
    const { batchId } = doc.data();
    if (!batchId) {
      if (isLegacy(doc, now)) missingBatch++;
      continue;
    }
    if (!grouped.has(batchId)) grouped.set(batchId, []);
    grouped.get(batchId).push(doc);
  }
  const candidates = [...grouped].filter(([, docs]) => docs.some(doc => isLegacy(doc, now)));
  console.log(projectId + ': ' + candidates.reduce((total, [, docs]) =>
    total + docs.filter(doc => isLegacy(doc, now)).length, 0) +
    ' active legacy coupons across ' + candidates.length + ' batches.');
  if (missingBatch) console.log('Active legacy records without a batch: ' + missingBatch + ' (skipped).');
  if (!apply) return;

  for (const [batchId, docs] of candidates) {
    if (docs.length > 150) throw new Error('Batch exceeds the migration transaction limit.');
    const legacy = docs.filter(doc => isLegacy(doc, now));
    const codes = generateCouponCodes(legacy.length);
    const replacements = new Map(legacy.map((doc, index) => [doc.id, codes[index]]));
    const number = await db.runTransaction(async tx => {
      const batch = await tx.get(batches.doc(batchId));
      if (!batch.exists) throw new Error('Coupon batch metadata is missing.');
      const sequence = await tx.get(counter);
      const current = await Promise.all(docs.map(doc => tx.get(doc.ref)));
      const validationTime = new Date();
      for (const doc of current) {
        const old = docs.find(candidate => candidate.id === doc.id);
        if (!doc.exists || doc.data().batchId !== batchId ||
            (replacements.has(doc.id) && (!isLegacy(doc, validationTime) ||
              doc.data().codeHash !== old.data().codeHash))) {
          throw new Error('A coupon changed while preparing its replacement. No changes were applied to this batch.');
        }
      }

      let batchNumber = batch.data().batchNumber;
      if (!batchNumber) {
        const nextValue = sequence.exists ? sequence.data().nextValue : 1;
        if (!Number.isSafeInteger(nextValue) || nextValue < 1 || nextValue >= Number.MAX_SAFE_INTEGER) {
          throw new Error('Coupon batch counter is invalid.');
        }
        batchNumber = String(nextValue).padStart(3, '0');
        tx.set(counter, { nextValue: nextValue + 1 }, { merge: true });
        tx.update(batch.ref, { batchNumber });
      }

      for (const doc of current) {
        const code = replacements.get(doc.id);
        if (!code) {
          if (doc.data().batchNumber !== batchNumber) tx.update(doc.ref, { batchNumber });
          continue;
        }
        const hash = codeHash(code);
        tx.create(coupons.doc(hash), {
          ...doc.data(), batchNumber, codeHash: hash, codeLast4: code.slice(-4),
          encryptedCode: encryptCouponCode(code, hash), rotatedAt: validationTime,
        });
        tx.delete(doc.ref);
      }
      return batchNumber;
    });
    console.log('Batch ' + number + ': replaced ' + legacy.length + ' coupons.');
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
