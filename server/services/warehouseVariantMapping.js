const { createHash } = require('node:crypto');

const packages = Object.freeze({
  ghee100: ['ghee100', 1],
  ghee250: ['ghee250', 1],
  ghee500: ['ghee500', 1],
  mustardOil1L: ['mustardOil1L', 1],
  mustardOil2L: ['mustardOil1L', 2],
  mustardOil3L: ['mustardOil1L', 3],
});

const documentId = value => typeof value === 'string' && value.length > 0 && value.length <= 128
  && !value.includes('/') && !['.', '..'].includes(value) && !/^__.*__$/.test(value);

/**
 * Parse and strictly validate `WAREHOUSE_VARIANTS`, rejecting missing keys,
 * unexpected fields, duplicate variant paths, cross-product oil mappings,
 * and ghee/oil product collisions.
 */
function parseWarehouseVariants(raw, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) throw new Error('WAREHOUSE_VARIANTS is required.');
    return { catalog: null, mappings: new Map() };
  }

  let catalog = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) throw new Error('WAREHOUSE_VARIANTS cannot be empty.');
    try {
      catalog = JSON.parse(raw);
    } catch {
      throw new Error('WAREHOUSE_VARIANTS must be valid JSON.');
    }
  }

  const expectedKeys = Object.keys(packages);
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    throw new Error('WAREHOUSE_VARIANTS must be a JSON object mapping all six packages.');
  }
  const actualKeys = Object.keys(catalog);
  if (actualKeys.length !== expectedKeys.length || expectedKeys.some(key => !Object.hasOwn(catalog, key))) {
    throw new Error('WAREHOUSE_VARIANTS must map all six packages.');
  }

  const normalizedCatalog = {};
  const parsedMappings = new Map();
  for (const [size, [item, bottles]] of Object.entries(packages)) {
    const entry = catalog[size];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).some(key => key !== 'productId' && key !== 'variantId')) {
      throw new Error(`Invalid warehouse mapping entry for ${size}.`);
    }
    const { productId, variantId } = entry;
    if (!documentId(productId) || !documentId(variantId)) {
      throw new Error(`Invalid warehouse mapping for ${size}.`);
    }
    const path = `products/${productId}/variants/${variantId}`;
    if (parsedMappings.has(path)) throw new Error('Warehouse variants must be unique.');
    parsedMappings.set(path, { item, bottles });
    normalizedCatalog[size] = { productId, variantId };
  }

  const oilProducts = ['mustardOil1L', 'mustardOil2L', 'mustardOil3L'].map(key => normalizedCatalog[key].productId);
  if (new Set(oilProducts).size !== 1) throw new Error('The three oil variants must belong to the same product.');
  const gheeProducts = ['ghee100', 'ghee250', 'ghee500'].map(key => normalizedCatalog[key].productId);
  if (gheeProducts.includes(oilProducts[0])) {
    throw new Error('Ghee and mustard oil variants must belong to distinct products.');
  }

  return { catalog: normalizedCatalog, mappings: parsedMappings };
}

function canonicalWarehouseVariantsJson(raw) {
  const { catalog } = parseWarehouseVariants(raw, { required: true });
  return JSON.stringify(catalog);
}

function assertWarehouseVariantsMatch(leftRaw, rightRaw) {
  const left = canonicalWarehouseVariantsJson(leftRaw);
  const right = canonicalWarehouseVariantsJson(rightRaw);
  if (left !== right) {
    throw new Error('WAREHOUSE_VARIANTS mappings do not match across services.');
  }
  return left;
}

let cachedRawWarehouseVariants;
const mappings = new Map();

function syncMappingsFromEnv() {
  const raw = process.env.WAREHOUSE_VARIANTS;
  if (raw === cachedRawWarehouseVariants) return mappings;
  const parsed = parseWarehouseVariants(raw).mappings;
  mappings.clear();
  for (const [k, v] of parsed) mappings.set(k, v);
  cachedRawWarehouseVariants = raw;
  return mappings;
}

syncMappingsFromEnv();

function getWarehouseMapping(productId, variantId, customMappings = mappings) {
  if (customMappings === mappings) syncMappingsFromEnv();
  return customMappings.get(`products/${productId}/variants/${variantId}`);
}

function packagedVariantBalanceId(productId, variantId) {
  if (!documentId(productId) || !documentId(variantId)) {
    throw new Error('Invalid product or variant ID.');
  }
  const candidate = `variant__${productId}__${variantId}`;
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(candidate)) return candidate;
  return `variant_${createHash('sha256').update(`${productId}/${variantId}`).digest('hex').slice(0, 40)}`;
}

function resolvePackagedStockTarget(productId, variantId, customMappings = mappings) {
  if (customMappings === mappings) syncMappingsFromEnv();
  const mapping = getWarehouseMapping(productId, variantId, customMappings);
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

function writeWarehouseAvailability(transaction, changes, timestamp, customMappings = mappings) {
  if (customMappings === mappings) syncMappingsFromEnv();
  const { db } = require('../firebase/firebase-config');
  const byItem = new Map(changes.map(change => [change.item, change]));
  for (const [path, warehouseStock] of customMappings) {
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
    if (customMappings.has(path)) continue;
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

function physicalVariantUnits(variant) {
  if (variant?.warehouseStock?.bottles > 1) return 0;
  if (typeof variant?.packagedStock === 'number') return variant.packagedStock;
  if (typeof variant?.units_in_stock === 'number') return variant.units_in_stock;
  return typeof variant?.quantity === 'number' ? variant.quantity : 0;
}

async function readStockBalanceMap() {
  const { db } = require('../firebase/firebase-config');
  const col = db.collection('stockBalances');
  const query = typeof col.select === 'function' ? col.select('quantity') : col;
  const snapshot = await query.get();
  return new Map(snapshot.docs.map(doc => [doc.id, Number(doc.data()?.quantity) || 0]));
}

function variantAvailabilityFromMap(productId, variantId, balanceMap, customMappings = mappings) {
  if (customMappings === mappings) syncMappingsFromEnv();
  const target = resolvePackagedStockTarget(productId, variantId, customMappings);
  const balanceQuantity = balanceMap.get(target.item) ?? 0;
  return {
    availableUnits: availableUnitsFromBalance(balanceQuantity, target.bottles),
    physicalUnits: physicalVariantUnitsFromBalance(balanceQuantity, target),
    target,
  };
}

module.exports = {
  packages,
  mappings,
  getWarehouseMapping,
  packagedVariantBalanceId,
  resolvePackagedStockTarget,
  isPackagedVariantBalanceId,
  writeWarehouseAvailability,
  availableUnitsFromBalance,
  physicalVariantUnitsFromBalance,
  physicalVariantUnits,
  readStockBalanceMap,
  variantAvailabilityFromMap,
  documentId,
  parseWarehouseVariants,
  canonicalWarehouseVariantsJson,
  assertWarehouseVariantsMatch,
};
