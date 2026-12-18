const { createHash } = require('node:crypto');
const { db } = require('../firebase/firebase-config');

const packages = {
  ghee100: ['ghee100', 1],
  ghee250: ['ghee250', 1],
  ghee500: ['ghee500', 1],
  mustardOil1L: ['mustardOil1L', 1],
  mustardOil2L: ['mustardOil1L', 2],
  mustardOil3L: ['mustardOil1L', 3],
};

const mappings = new Map();
const documentId = value => typeof value === 'string' && value.length > 0 && value.length <= 128
  && !value.includes('/') && !['.', '..'].includes(value) && !/^__.*__$/.test(value);

if (process.env.WAREHOUSE_VARIANTS) {
  const catalog = JSON.parse(process.env.WAREHOUSE_VARIANTS);
  if (!catalog || Object.keys(catalog).length !== Object.keys(packages).length) {
    throw new Error('WAREHOUSE_VARIANTS must map all six packages.');
  }
  for (const [size, [item, bottles]] of Object.entries(packages)) {
    const { productId, variantId } = catalog[size] ?? {};
    if (!documentId(productId) || !documentId(variantId)) throw new Error(`Invalid warehouse mapping for ${size}.`);
    const path = `products/${productId}/variants/${variantId}`;
    if (mappings.has(path)) throw new Error('Warehouse variants must be unique.');
    mappings.set(path, { item, bottles });
  }
  const oilProducts = ['mustardOil1L', 'mustardOil2L', 'mustardOil3L'].map(key => catalog[key].productId);
  if (new Set(oilProducts).size !== 1) throw new Error('The three oil variants must belong to the same product.');
}

function getWarehouseMapping(productId, variantId) {
  return mappings.get(`products/${productId}/variants/${variantId}`);
}

function packagedVariantBalanceId(productId, variantId) {
  if (!documentId(productId) || !documentId(variantId)) {
    throw new Error('Invalid product or variant ID.');
  }
  const candidate = `variant__${productId}__${variantId}`;
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(candidate)) return candidate;
  return `variant_${createHash('sha256').update(`${productId}/${variantId}`).digest('hex').slice(0, 40)}`;
}

function resolvePackagedStockTarget(productId, variantId) {
  const mapping = getWarehouseMapping(productId, variantId);
  if (mapping) {
    return {
      item: mapping.item,
      bottles: mapping.bottles,
      isWarehouseMapped: true,
      isSharedPool: mapping.bottles > 1,
    };
  }
  return {
    item: packagedVariantBalanceId(productId, variantId),
    bottles: 1,
    productId,
    variantId,
    isWarehouseMapped: false,
    isSharedPool: false,
  };
}

function isPackagedVariantBalanceId(item) {
  return typeof item === 'string' && (item.startsWith('variant__') || /^variant_[a-f0-9]{40}$/.test(item));
}

function writeWarehouseAvailability(transaction, changes, timestamp) {
  const byItem = new Map(changes.map(change => [change.item, change]));
  for (const [path, warehouseStock] of mappings) {
    const change = byItem.get(warehouseStock.item);
    if (!change) continue;
    const units = Math.floor(change.after / warehouseStock.bottles);
    transaction.update(db.doc(path), {
      warehouseStock,
      inStock: units > 0,
      stockStatus: units > 0 ? 'in_stock' : 'out_of_stock',
      updatedAt: timestamp,
    });
  }
  for (const change of changes) {
    if (!change.productId || !change.variantId) continue;
    const path = `products/${change.productId}/variants/${change.variantId}`;
    if (mappings.has(path)) continue;
    const units = change.after;
    transaction.update(db.doc(path), {
      inStock: units > 0,
      stockStatus: units > 0 ? 'in_stock' : 'out_of_stock',
      updatedAt: timestamp,
    });
  }
}

function availableUnitsFromBalance(balanceQuantity, bottles = 1) {
  const qty = Number(balanceQuantity);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  return Math.floor(qty / Math.max(1, Number(bottles) || 1));
}

function physicalVariantUnitsFromBalance(balanceQuantity, target) {
  if (target?.isSharedPool) return 0;
  return availableUnitsFromBalance(balanceQuantity, target?.bottles ?? 1);
}

async function readStockBalanceMap() {
  const col = db.collection('stockBalances');
  const query = typeof col.select === 'function' ? col.select('quantity') : col;
  const snapshot = await query.get();
  return new Map(snapshot.docs.map(doc => [doc.id, Number(doc.data()?.quantity) || 0]));
}

function variantAvailabilityFromMap(productId, variantId, balanceMap) {
  const target = resolvePackagedStockTarget(productId, variantId);
  const balanceQuantity = balanceMap.get(target.item) ?? 0;
  return {
    availableUnits: availableUnitsFromBalance(balanceQuantity, target.bottles),
    physicalUnits: physicalVariantUnitsFromBalance(balanceQuantity, target),
    target,
  };
}

module.exports = {
  mappings,
  getWarehouseMapping,
  packagedVariantBalanceId,
  resolvePackagedStockTarget,
  isPackagedVariantBalanceId,
  writeWarehouseAvailability,
  availableUnitsFromBalance,
  physicalVariantUnitsFromBalance,
  readStockBalanceMap,
  variantAvailabilityFromMap,
  documentId,
};
