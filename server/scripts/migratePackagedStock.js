const { parseArgs } = require('node:util');
const { db, FieldValue } = require('../firebase/firebase-config');
const { appEnv, projectId } = require('../env');
const { getWarehouseMapping, packagedVariantBalanceId } = require('../services/warehouseVariantMapping');

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      actor: { type: 'string', default: 'migration-script' },
    },
  });

  const apply = Boolean(values.apply) && !values['dry-run'];
  const actorId = values.actor.trim() || 'migration-script';

  console.log(`Packaged stock migration (${apply ? 'APPLY' : 'DRY RUN'}) for ${appEnv} project ${projectId}`);

  const [productsSnap, balancesSnap, combosSnap] = await Promise.all([
    db.collection('products').select('name').get(),
    db.collection('stockBalances').get(),
    db.collection('combos').select('name', 'title', 'units_in_stock', 'inStock', 'stockStatus').get(),
  ]);

  const existingBalances = new Map(balancesSnap.docs.map(doc => [doc.id, doc.data()]));
  const variantSeedOps = [];
  const variantDeleteRefs = [];

  for (const productDoc of productsSnap.docs) {
    const variantsSnap = await productDoc.ref.collection('variants').get();
    for (const variantDoc of variantsSnap.docs) {
      const data = variantDoc.data();
      const hasLegacyField = Object.hasOwn(data, 'units_in_stock');
      if (hasLegacyField) {
        variantDeleteRefs.push(variantDoc.ref);
      }

      if (getWarehouseMapping(productDoc.id, variantDoc.id)) continue;

      const legacyUnits = Number.isSafeInteger(data.units_in_stock) && data.units_in_stock > 0
        ? data.units_in_stock
        : 0;
      const balanceId = packagedVariantBalanceId(productDoc.id, variantDoc.id);
      if (!existingBalances.has(balanceId) && legacyUnits > 0) {
        variantSeedOps.push({
          productId: productDoc.id,
          productName: productDoc.data().name || productDoc.id,
          variantId: variantDoc.id,
          weight: data.weight || data.name || variantDoc.id,
          balanceId,
          quantity: legacyUnits,
        });
      }
    }
  }

  const comboLegacyFields = ['units_in_stock', 'inStock', 'stockStatus'];
  const comboDeleteRefs = [];
  for (const comboDoc of combosSnap.docs) {
    const data = comboDoc.data();
    if (comboLegacyFields.some(field => Object.hasOwn(data, field))) {
      comboDeleteRefs.push(comboDoc.ref);
    }
  }

  console.log(`Variants to seed into stockBalances: ${variantSeedOps.length}`);
  if (variantSeedOps.length) {
    console.table(variantSeedOps.map(({ productName, weight, balanceId, quantity }) => ({
      productName, weight, balanceId, quantity,
    })));
  }
  console.log(`Variant docs with units_in_stock to delete: ${variantDeleteRefs.length}`);
  console.log(`Combo docs with legacy stock fields to delete: ${comboDeleteRefs.length}`);

  if (!apply) {
    console.log('Dry run complete. Pass --apply to execute changes.');
    return;
  }

  for (const op of variantSeedOps) {
    await db.runTransaction(async transaction => {
      const balanceRef = db.collection('stockBalances').doc(op.balanceId);
      const movementRef = db.collection('stockMovements').doc(`packaged-opening-${op.balanceId}`);
      const [balanceSnap, movementSnap] = await transaction.getAll(balanceRef, movementRef);
      if (balanceSnap.exists || movementSnap.exists) return;

      const timestamp = FieldValue.serverTimestamp();
      const change = {
        item: op.balanceId,
        unit: 'units',
        delta: op.quantity,
        before: 0,
        after: op.quantity,
        productId: op.productId,
        variantId: op.variantId,
      };
      transaction.set(balanceRef, {
        kind: 'packaged_variant',
        productId: op.productId,
        variantId: op.variantId,
        unit: 'units',
        quantity: op.quantity,
        updatedAt: timestamp,
      });
      transaction.create(movementRef, {
        type: 'opening',
        source: { productId: op.productId, variantId: op.variantId },
        details: { reason: 'Migrated from legacy variant units_in_stock' },
        changes: [change],
        actorId,
        postedAt: timestamp,
      });
    });
  }

  const writer = db.bulkWriter();
  for (const ref of variantDeleteRefs) {
    writer.update(ref, { units_in_stock: FieldValue.delete() });
  }
  const comboDeletePatch = Object.fromEntries(
    comboLegacyFields.map(field => [field, FieldValue.delete()]),
  );
  for (const ref of comboDeleteRefs) {
    writer.update(ref, comboDeletePatch);
  }
  await writer.close();

  console.log('Migration applied successfully.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
