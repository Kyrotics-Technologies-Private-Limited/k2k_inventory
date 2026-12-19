const { db, FieldValue } = require('../firebase/firebase-config');
const { StockError, prepareChanges, writeChanges } = require('./warehouseStockService');
const { documentId, resolvePackagedStockTarget } = require('./warehouseVariantMapping');
const { enrichOrderLineItem } = require('./orderItemSnapshotService');

function lineQuantity(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new StockError('Order quantities must be positive whole numbers.');
  return value;
}

function collectDemand(lines, customMappings) {
  const warehouse = {};
  const metadata = {};
  for (const { productId, variantId, quantity } of lines) {
    if (!documentId(productId) || !documentId(variantId)) throw new StockError('Invalid product or variant.');
    const amount = lineQuantity(quantity);
    const target = resolvePackagedStockTarget(productId, variantId, customMappings);
    warehouse[target.item] = lineQuantity((warehouse[target.item] ?? 0) + amount * target.bottles);
    if (target.productId && target.variantId) {
      metadata[target.item] = { productId: target.productId, variantId: target.variantId };
    }
  }
  return { warehouse, metadata, variants: [] };
}

function variantKey(productId, variantId) {
  return `products/${productId}/variants/${variantId}`;
}

function comboComponents(combo, count) {
  if (!Array.isArray(combo.items) || !combo.items.length) throw new StockError('Combo has no components.', 409);
  return combo.items.map(component => {
    if (!component || typeof component !== 'object' || Array.isArray(component)) {
      throw new StockError('Combo contains an invalid component.', 409);
    }
    if (component.comboId !== undefined || component.combo_id !== undefined || component.isCombo === true) {
      throw new StockError('Nested combos are not supported.', 409);
    }
    return {
      productId: component.productId,
      variantId: component.variantId,
      quantity: lineQuantity(lineQuantity(component.quantity) * count),
    };
  });
}

async function readVariants(transaction, lines) {
  const paths = new Set(lines.map(({ productId, variantId }) => variantKey(productId, variantId)));
  if (!paths.size) return new Map();
  const docs = await transaction.getAll(...Array.from(paths, path => db.doc(path)));
  return new Map(docs.map(doc => [doc.ref.path, doc]));
}

function writeInventory(transaction, orderRef, actorId, type, warehouse, extraDetails = {}) {
  if (!warehouse.length) return;
  const timestamp = FieldValue.serverTimestamp();
  writeChanges(transaction, warehouse, timestamp);
  transaction.create(db.collection('stockMovements').doc(`${type}-${orderRef.id}`), {
    type,
    source: { orderId: orderRef.id },
    details: { ...extraDetails },
    changes: warehouse,
    actorId,
    postedAt: timestamp,
  });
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
        ...item,
        itemType: 'combo',
        comboId,
        quantity,
        name,
        productName: name,
        price,
        unit_price: price,
        ...(options.allowCustomPrice ? { effective_unit_price: price, catalog_price: catalogPrice, original_price: catalogPrice } : {}),
        image: combo.images?.main ?? '',
        gstPercentage: combo.pricing?.gstPercentage ?? 0,
        stockComponents: included,
      });
    } else {
      const line = { productId: item.productId ?? item.product_id, variantId: item.variantId ?? item.variant_id, quantity };
      orderLines.push({ ...item, itemType: 'product', ...line });
      components.push(line);
    }
  }

  const demand = collectDemand(components);
  const docs = await readVariants(transaction, components);
  for (const line of components) {
    if (!docs.get(variantKey(line.productId, line.variantId))?.exists) throw new StockError('Order variant was not found.', 404);
  }
  const warehouse = await prepareChanges(
    transaction,
    Object.fromEntries(Object.entries(demand.warehouse).map(([item, quantity]) => [item, -quantity])),
    demand.metadata,
  );
  let enrichedItems;
  try {
    enrichedItems = await Promise.all(orderLines.map(item => item.comboId ? item : enrichOrderLineItem(
      item, docs.get(variantKey(item.productId, item.variantId)).data(), options,
    )));
  } catch (error) {
    throw new StockError(error.message || 'Invalid order line item.');
  }
  writeInventory(transaction, orderRef, actorId, 'sale', warehouse);
  return { items: enrichedItems, stockDeduction: demand };
}

async function restoreOrderStock(transaction, orderRef, order, actorId) {
  if (order?.restocked) return false;
  if (order?.orderSource === 'admin_assisted' && order.stockDeductionStatus !== 'deducted') {
    return false;
  }

  // Historical orders placed before packaged-stock tracking have no stockDeduction snapshot.
  if (!order?.stockDeduction) {
    const hasItems = Array.isArray(order?.items) && order.items.some(
      item => item.comboId || item.combo_id || item.isCombo || (item.productId && item.variantId),
    );
    return hasItems;
  }

  const warehouseDeltas = { ...(order.stockDeduction.warehouse || {}) };
  const metadata = { ...(order.stockDeduction.metadata || {}) };

  // Ensure non-warehouse assisted items carry variant metadata if snapshot recorded componentVariants.
  if (Array.isArray(order.packedDemandSnapshot?.componentVariants)) {
    for (const v of order.packedDemandSnapshot.componentVariants) {
      if (!v?.stockItem || !Object.hasOwn(warehouseDeltas, v.stockItem)) continue;
      if (!metadata[v.stockItem] && v.productId && v.variantId) {
        const target = resolvePackagedStockTarget(v.productId, v.variantId);
        if (target.productId && target.variantId) {
          metadata[target.item] = { productId: target.productId, variantId: target.variantId };
        }
      }
    }
  }

  // Support pre-migration orders whose stockDeduction stored non-warehouse lines in variants[]
  if (Array.isArray(order.stockDeduction.variants) && order.stockDeduction.variants.length) {
    const converted = collectDemand(order.stockDeduction.variants);
    for (const [item, qty] of Object.entries(converted.warehouse)) {
      warehouseDeltas[item] = (warehouseDeltas[item] ?? 0) + qty;
    }
    Object.assign(metadata, converted.metadata);
  }

  const warehouse = await prepareChanges(transaction, warehouseDeltas, metadata);
  writeInventory(transaction, orderRef, actorId, 'saleReversal', warehouse);
  return false;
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
  return demands.map(demand => {
    const entries = demand ? Object.entries(demand.warehouse) : [];
    if (!entries.length) return 0;
    return Math.min(...entries.map(([item, count]) => Math.floor((balances.get(item) ?? 0) / count)));
  });
}

module.exports = {
  collectDemand,
  comboComponents,
  writeInventory,
  deductOrderStock,
  restoreOrderStock,
  getComboAvailability,
};
