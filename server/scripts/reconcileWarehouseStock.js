const { parseArgs } = require('node:util');
const { readFile } = require('node:fs/promises');
const { db, FieldValue } = require('../firebase/firebase-config');
const { appEnv, projectId } = require('../env');
const { balances, getBalances, prepareChanges, writeChanges } = require('../services/warehouseStockService');
const { mappings, getWarehouseMapping } = require('../services/warehouseVariantMapping');

const openingRef = db.collection('stockMovements').doc('warehouse-opening-v1');

function readCounts(data) {
  if (!data || Object.keys(data).length !== Object.keys(balances).length) {
    throw new Error('Opening counts must include all eight stock items.');
  }
  return Object.fromEntries(Object.keys(balances).map(item => {
    const count = data[item];
    if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Invalid opening count for ${item}.`);
    return [item, count];
  }));
}

async function postOpeningCounts(counts, actorId) {
  return db.runTransaction(async transaction => {
    const existing = await transaction.get(openingRef);
    if (existing.exists) {
      const previous = existing.data().details;
      const sameMapping = [...mappings].every(([path, mapping]) =>
        mapping.item === previous.variants?.[path]?.item && mapping.bottles === previous.variants?.[path]?.bottles);
      if (!Object.keys(counts).every(item => counts[item] === previous.counts?.[item]) || !sameMapping) {
        throw new Error('Opening counts or variant mapping differ from the posted snapshot.');
      }
      return false;
    }
    const stock = db.collection('stockBalances');
    const items = Object.keys(counts);
    const docs = await transaction.getAll(...items.map(item => stock.doc(item)));
    const deltas = Object.fromEntries(items.map((item, index) => [
      item, counts[item] - (docs[index].exists ? docs[index].data().quantity : 0),
    ]));
    const changes = await prepareChanges(transaction, deltas);
    const unchanged = items.filter(item => deltas[item] === 0).map(item => ({
      item, unit: balances[item], delta: 0, before: counts[item], after: counts[item],
    }));
    const snapshot = [...changes, ...unchanged];
    const timestamp = FieldValue.serverTimestamp();
    writeChanges(transaction, snapshot, timestamp);
    transaction.create(openingRef, {
      type: 'opening', source: null, postedAt: timestamp, actorId, changes: snapshot,
      details: { counts, variants: Object.fromEntries(mappings) },
    });
    return true;
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      counts: { type: 'string' },
      actor: { type: 'string' },
      apply: { type: 'boolean' },
      'remove-combo-stock': { type: 'boolean' },
    },
  });
  if (!mappings.size) throw new Error('Configure WAREHOUSE_VARIANTS before running warehouse reconciliation.');
  if (values.apply && (!values.counts || !values.actor?.trim())) throw new Error('--apply requires --counts and --actor.');
  if (values.apply && values['remove-combo-stock']) throw new Error('Run opening counts and combo cleanup separately.');
  const counts = values.counts ? readCounts(JSON.parse(await readFile(values.counts, 'utf8'))) : null;
  const paths = [...mappings.keys()];
  const variantDocs = await db.getAll(...paths.map(path => db.doc(path)));
  if (variantDocs.some(doc => !doc.exists)) {
    throw new Error(`Mapped variants missing: ${variantDocs.filter(doc => !doc.exists).map(doc => doc.ref.path).join(', ')}`);
  }
  const current = await getBalances();
  const balanceByItem = new Map(current.map(entry => [entry.item, entry.quantity]));
  console.log(`Warehouse reconciliation for ${appEnv} project ${projectId}`);
  console.table(variantDocs.map(doc => {
    const mapping = mappings.get(doc.ref.path);
    const balanceQty = balanceByItem.get(mapping.item) ?? 0;
    return {
      path: doc.ref.path,
      size: doc.data().weight,
      currentAvailable: Math.floor(balanceQty / mapping.bottles),
      ...mapping,
    };
  }));

  const combos = await db.collection('combos').select('name', 'title', 'items', 'units_in_stock', 'inStock', 'stockStatus').get();
  const affected = [];
  const legacy = [];
  const stockFields = ['units_in_stock', 'inStock', 'stockStatus'];
  combos.forEach(doc => {
    const combo = doc.data();
    if (stockFields.some(field => Object.hasOwn(combo, field))) legacy.push(doc.ref);
    for (const item of Array.isArray(combo.items) ? combo.items : []) {
      const mapping = getWarehouseMapping(item.productId, item.variantId);
      if (!mapping) continue;
      affected.push({
        combo: combo.name || combo.title || doc.id, id: doc.id, variant: item.variantName || item.variantId,
        quantity: item.quantity, stockItem: mapping.item, bottles: item.quantity * mapping.bottles,
      });
    }
  });
  console.log('Combo components connected to warehouse stock');
  console.table(affected);
  console.log(`${legacy.length} combo documents have legacy stock fields.`);

  const orderStatus = ['Placed', 'placed', 'Processing', 'processing', 'Shipped', 'shipped'];
  const pending = await db.collection('orders').where('status', 'in', orderStatus).select('items', 'stockDeduction').get();
  const review = pending.docs.filter(doc => {
    const order = doc.data();
    return !order.stockDeduction && Array.isArray(order.items) && order.items.some(item =>
      item.comboId || item.combo_id || item.isCombo ||
      getWarehouseMapping(item.productId ?? item.product_id, item.variantId ?? item.variant_id));
  });
  console.log('Pending pre-cutover orders to reconcile:', review.map(doc => doc.id).join(', ') || 'none');

  console.table(current.map(({ item, unit, quantity }) => ({
    item, unit, recorded: quantity, ...(counts && { counted: counts[item], change: counts[item] - quantity }),
  })));

  if (values.apply) {
    const posted = await postOpeningCounts(counts, values.actor.trim());
    console.log(posted ? 'Opening counts posted.' : 'Opening count snapshot was already posted.');
  } else if (values['remove-combo-stock']) {
    const writer = db.bulkWriter();
    const updates = legacy.map(ref => writer.update(ref, Object.fromEntries(
      stockFields.map(field => [field, FieldValue.delete()]),
    )));
    const completion = Promise.allSettled(updates);
    await writer.close();
    const failed = (await completion).filter(result => result.status === 'rejected');
    if (failed.length) throw new Error(`Cleanup failed for ${failed.length} combo documents. Retry the command.`);
    console.log(`Cleared legacy stock fields from ${legacy.length} combo documents.`);
  } else {
    console.log('Dry run complete.');
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
