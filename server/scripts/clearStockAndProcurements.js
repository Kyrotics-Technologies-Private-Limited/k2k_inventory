require('../env');

const { db, FieldValue } = require('../firebase/firebase-config');

const COLLECTIONS_TO_CLEAR = ['procurements', 'stockMovements', 'stockBalances'];
const BATCH_SIZE = 400;

function parseArgs(argv) {
  const args = new Set(argv);
  const apply = args.has('--apply');
  const dryRun = args.has('--dry-run') || !apply;
  const confirmProduction = args.has('--confirm-production');
  return { apply, dryRun, confirmProduction };
}

async function deleteCollection(collectionName, dryRun) {
  const colRef = db.collection(collectionName);
  let count = 0;

  if (dryRun) {
    const snap = await colRef.select().get();
    return snap.size;
  }

  while (true) {
    const snap = await colRef.limit(BATCH_SIZE).select().get();
    if (snap.empty) break;
    const batch = db.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
    count += snap.size;
  }
  return count;
}

async function resetVariantStockFlags(dryRun) {
  const productsSnap = await db.collection('products').select().get();
  const updates = [];

  for (const productDoc of productsSnap.docs) {
    const variantsSnap = await productDoc.ref.collection('variants').get();
    for (const variantDoc of variantsSnap.docs) {
      const data = variantDoc.data() || {};
      const needsFlagReset = data.inStock === true || (data.stockStatus && data.stockStatus !== 'out_of_stock');
      const hasLegacyUnits = typeof data.units_in_stock === 'number' && data.units_in_stock > 0;
      const hasLegacyPackaged = typeof data.packagedStock === 'number' && data.packagedStock > 0;

      if (needsFlagReset || hasLegacyUnits || hasLegacyPackaged) {
        const patch = {
          inStock: false,
          stockStatus: 'out_of_stock',
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (hasLegacyUnits) patch.units_in_stock = 0;
        if (hasLegacyPackaged) patch.packagedStock = 0;
        updates.push({ ref: variantDoc.ref, patch });
      }
    }
  }

  if (!dryRun && updates.length > 0) {
    for (let i = 0; i < updates.length; i += BATCH_SIZE) {
      const batch = db.batch();
      for (const { ref, patch } of updates.slice(i, i + BATCH_SIZE)) {
        batch.update(ref, patch);
      }
      await batch.commit();
    }
  }

  return updates.length;
}

async function main() {
  const { apply, dryRun, confirmProduction } = parseArgs(process.argv.slice(2));
  const appEnv = process.env.APP_ENV;
  const projectId = process.env.FIREBASE_PROJECT_ID;

  if (apply && appEnv === 'production' && !confirmProduction) {
    throw new Error('Refusing to clear production data without --confirm-production.');
  }

  console.log(`[clearStockAndProcurements] env=${appEnv} project=${projectId} mode=${dryRun ? 'DRY-RUN' : 'APPLY'}`);

  const results = {};
  for (const name of COLLECTIONS_TO_CLEAR) {
    results[name] = await deleteCollection(name, dryRun);
  }
  results.variantsReset = await resetVariantStockFlags(dryRun);

  console.log(JSON.stringify({ mode: dryRun ? 'dry-run' : 'applied', projectId, results }, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[clearStockAndProcurements] failed:', err.message);
    process.exit(1);
  });
