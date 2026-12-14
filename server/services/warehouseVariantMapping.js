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

function writeWarehouseAvailability(transaction, changes, timestamp) {
  const after = new Map(changes.map(change => [change.item, change.after]));
  for (const [path, warehouseStock] of mappings) {
    if (!after.has(warehouseStock.item)) continue;
    const units = Math.floor(after.get(warehouseStock.item) / warehouseStock.bottles);
    transaction.update(db.doc(path), {
      warehouseStock,
      units_in_stock: units,
      inStock: units > 0,
      stockStatus: units > 0 ? 'in_stock' : 'out_of_stock',
      updatedAt: timestamp,
    });
  }
}

function physicalVariantUnits(variant) {
  if (variant.warehouseStock?.bottles > 1) return 0;
  if (typeof variant.units_in_stock === 'number') return variant.units_in_stock;
  return typeof variant.quantity === 'number' ? variant.quantity : 0;
}

module.exports = {
  mappings, getWarehouseMapping, writeWarehouseAvailability, physicalVariantUnits, documentId,
};
