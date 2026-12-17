const { db, FieldValue } = require('../firebase/firebase-config');
const { StockError, prepareChanges, writeChanges } = require('./warehouseStockService');
const { documentId, getWarehouseMapping } = require('./warehouseVariantMapping');
const { enrichOrderLineItem } = require('./orderItemSnapshotService');

function lineQuantity(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new StockError('Order quantities must be positive whole numbers.');
  return value;
}

function collectDemand(lines) {
  const warehouse = {};
  const variants = new Map();
  for (const { productId, variantId, quantity } of lines) {
    if (!documentId(productId) || !documentId(variantId)) throw new StockError('Invalid product or variant.');
    const amount = lineQuantity(quantity);
    const mapping = getWarehouseMapping(productId, variantId);
    if (mapping) {
      warehouse[mapping.item] = lineQuantity((warehouse[mapping.item] ?? 0) + amount * mapping.bottles);
    } else {
      const key = variantKey(productId, variantId);
      const previous = variants.get(key)?.quantity ?? 0;
      variants.set(key, { productId, variantId, quantity: lineQuantity(previous + amount) });
    }
  }
  return { warehouse, variants: [...variants.values()] };
}

function variantKey(productId, variantId) {
  return `products/${productId}/variants/${variantId}`;
}

function comboComponents(combo, count) {
  if (!Array.isArray(combo.items) || !combo.items.length) throw new StockError('Combo has no components.', 409);
  return combo.items.map(({ productId, variantId, quantity }) => ({
    productId, variantId, quantity: lineQuantity(lineQuantity(quantity) * count),
  }));
}

async function readVariants(transaction, lines) {
  const paths = new Set(lines.map(({ productId, variantId }) => variantKey(productId, variantId)));
  if (!paths.size) return new Map();
  const docs = await transaction.getAll(...Array.from(paths, path => db.doc(path)));
  return new Map(docs.map(doc => [doc.ref.path, doc]));
}

function variantChanges(demand, docs, direction, allowMissing = false) {
  const changes = [];
  for (const { productId, variantId, quantity } of demand) {
    const doc = docs.get(variantKey(productId, variantId));
    if (!doc?.exists && allowMissing) continue;
    if (!doc?.exists) throw new StockError(`Variant ${variantId} was not found.`, 404);
    const data = doc.data();
    const units = (data.units_in_stock ?? 0) + quantity * direction;
    if (!Number.isSafeInteger(units) || units < 0 || (direction < 0 && data.inStock === false)) {
      throw new StockError(`Insufficient stock for variant ${variantId}.`, 409);
    }
    changes.push({ ref: doc.ref, units });
  }
  return changes;
}

function writeInventory(transaction, orderRef, actorId, type, warehouse, variants) {
  const timestamp = FieldValue.serverTimestamp();
  for (const { ref, units } of variants) {
    transaction.update(ref, {
      units_in_stock: units, inStock: units > 0,
      stockStatus: units > 0 ? 'in_stock' : 'out_of_stock', updatedAt: timestamp,
    });
  }
  if (warehouse.length) {
    writeChanges(transaction, warehouse, timestamp);
    transaction.create(db.collection('stockMovements').doc(`${type}-${orderRef.id}`), {
      type, source: { orderId: orderRef.id }, details: {}, changes: warehouse, actorId, postedAt: timestamp,
    });
  }
}

async function deductOrderStock(transaction, orderRef, items, actorId, options = {}) {
  const orderLines = [];
  const components = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') throw new StockError('Invalid order line.');
    const quantity = lineQuantity(item.quantity);
    const comboId = item.comboId ?? item.combo_id ?? (item.isCombo === true ? item.productId : undefined);
    if (comboId !== undefined) {
      if (!documentId(comboId)) throw new StockError('Invalid combo ID.');
      const doc = await transaction.get(db.collection('combos').doc(comboId));
      if (!doc.exists || (doc.data().status ?? 'active') !== 'active') {
        throw new StockError('Combo is unavailable.', 404);
      }
      const combo = doc.data();
      const included = comboComponents(combo, quantity);
      components.push(...included);
      const name = combo.name ?? combo.title ?? '';
      const catalogPrice = combo.pricing?.comboPrice ?? combo.comboPrice ?? 0;
      let price = catalogPrice;
      if (options.allowCustomPrice) {
        const raw = item.unit_price ?? item.price;
        const num = Number(raw);
        if (raw === '' || raw === null || raw === undefined || !Number.isFinite(num) || num < 0 || num > 1e9) {
          throw new StockError('Offline order items must have a valid non-negative unit price.');
        }
        price = Math.round(num * 100) / 100;
      }
      orderLines.push({
        ...item, comboId, quantity, name, productName: name, price, unit_price: price,
        ...(options.allowCustomPrice ? { effective_unit_price: price, catalog_price: catalogPrice, original_price: catalogPrice } : {}),
        image: combo.images?.main ?? '', gstPercentage: combo.pricing?.gstPercentage ?? 0,
        stockComponents: included,
      });
    } else {
      const line = { productId: item.productId ?? item.product_id, variantId: item.variantId ?? item.variant_id, quantity };
      orderLines.push({ ...item, ...line });
      components.push(line);
    }
  }

  const demand = collectDemand(components);
  const docs = await readVariants(transaction, components);
  for (const line of components) {
    if (!docs.get(variantKey(line.productId, line.variantId))?.exists) throw new StockError('Order variant was not found.', 404);
  }
  const legacy = variantChanges(demand.variants, docs, -1);
  const warehouse = await prepareChanges(transaction, Object.fromEntries(
    Object.entries(demand.warehouse).map(([item, quantity]) => [item, -quantity]),
  ));
  let enrichedItems;
  try {
    enrichedItems = await Promise.all(orderLines.map(item => item.comboId ? item : enrichOrderLineItem(
      item, docs.get(variantKey(item.productId, item.variantId)).data(), options,
    )));
  } catch (error) {
    throw new StockError(error.message || 'Invalid order line item.');
  }
  writeInventory(transaction, orderRef, actorId, 'sale', warehouse, legacy);
  return { items: enrichedItems, stockDeduction: demand };
}

async function restoreOrderStock(transaction, orderRef, order, actorId) {
  // Historical orders have no physical deduction snapshot. Review their managed returns during cutover.
  const historicalLines = (order.items ?? []).filter(item => item.productId && item.variantId && Number.isSafeInteger(item.quantity) && item.quantity > 0);
  const historical = order.stockDeduction ? null : collectDemand(historicalLines);
  const demand = order.stockDeduction ?? { warehouse: {}, variants: historical.variants };
  const docs = await readVariants(transaction, demand.variants);
  const legacy = variantChanges(demand.variants, docs, 1, !order.stockDeduction);
  const warehouse = await prepareChanges(transaction, demand.warehouse);
  writeInventory(transaction, orderRef, actorId, 'saleReversal', warehouse, legacy);
  return Boolean(historical && (Object.keys(historical.warehouse).length || (order.items ?? []).some(
    item => item.comboId || item.combo_id || item.isCombo,
  )));
}

async function getComboAvailability(combos) {
  if (!combos.length) return [];
  const demands = combos.map(combo => {
    try {
      return collectDemand(comboComponents(combo, 1));
    } catch (error) {
      if (!(error instanceof StockError)) throw error;
      return null;
    }
  });
  const balanceDocs = await db.collection('stockBalances').get();
  const balances = new Map(balanceDocs.docs.map(doc => [doc.id, doc.data().quantity]));
  const refs = new Map();
  for (const demand of demands) {
    for (const { productId, variantId } of demand?.variants ?? []) {
      const path = variantKey(productId, variantId);
      if (!refs.has(path)) refs.set(path, db.doc(path));
    }
  }
  const variants = refs.size ? await db.getAll(...refs.values()) : [];
  const units = new Map(variants.map(doc => [
    doc.ref.path, doc.exists && doc.data().inStock !== false ? doc.data().units_in_stock ?? 0 : 0,
  ]));
  return demands.map(demand => demand ? Math.min(
    ...Object.entries(demand.warehouse).map(([item, count]) => Math.floor((balances.get(item) ?? 0) / count)),
    ...demand.variants.map(({ productId, variantId, quantity }) => Math.floor((units.get(variantKey(productId, variantId)) ?? 0) / quantity)),
  ) : 0);
}

module.exports = { deductOrderStock, restoreOrderStock, getComboAvailability };
