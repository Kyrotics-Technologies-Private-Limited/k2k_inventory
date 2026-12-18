const { db } = require('../firebase/firebase-config');
const { readStockBalanceMap, variantAvailabilityFromMap } = require('./warehouseVariantMapping');

const PRODUCTS = 'products';
const LOW_STOCK_THRESHOLD = 5;

function deriveStockStatusFromTotalUnits(totalUnits) {
  if (totalUnits <= 0) return 'out_of_stock';
  if (totalUnits <= LOW_STOCK_THRESHOLD) return 'low_stock';
  return 'in_stock';
}

function deriveStockStatusFromVariants(productId, variantDataList, balanceMap) {
  const total = variantDataList.reduce(
    (sum, v) => sum + variantAvailabilityFromMap(productId, v.id, balanceMap).physicalUnits,
    0,
  );
  return deriveStockStatusFromTotalUnits(total);
}

async function fetchVariantsForProduct(productId) {
  const col = db.collection(PRODUCTS).doc(productId).collection('variants');
  const query = typeof col.select === 'function'
    ? col.select('name', 'weight', 'warehouseStock')
    : col;
  const snap = await query.get();
  return snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
}

async function mapWithBoundedConcurrency(items, fn, concurrency = 10) {
  const results = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const chunk = await Promise.all(items.slice(i, i + concurrency).map(fn));
    results.push(...chunk);
  }
  return results;
}

async function attachStockStatus(product, sharedBalanceMap) {
  if (!product?.id) return product;

  const [variants, balanceMap] = await Promise.all([
    fetchVariantsForProduct(product.id),
    sharedBalanceMap ? Promise.resolve(sharedBalanceMap) : readStockBalanceMap(),
  ]);
  return {
    ...product,
    stockStatus: deriveStockStatusFromVariants(product.id, variants, balanceMap),
  };
}

async function attachStockStatusToMany(products) {
  if (!products?.length) return products;
  const balanceMap = await readStockBalanceMap();
  return mapWithBoundedConcurrency(products, (p) => attachStockStatus(p, balanceMap));
}

// The product list already reads each product's variants to derive stock.
// Reuse that single read for its alert banner instead of running the entire
// dashboard aggregation (orders, customers and a second catalog scan).
async function catalogWithStockAlerts(products) {
  const balanceMap = await readStockBalanceMap();
  const rows = await mapWithBoundedConcurrency(products, async product => {
    const variants = await fetchVariantsForProduct(product.id);
    return {
      product: { ...product, stockStatus: deriveStockStatusFromVariants(product.id, variants, balanceMap) },
      variants,
    };
  });
  const outOfStockVariants = rows.flatMap(({ product, variants }) => {
    if (['disabled', 'draft'].includes((product.status || 'active').toLowerCase()) || product.isSample) return [];
    return variants
      .filter(v => variantAvailabilityFromMap(product.id, v.id, balanceMap).availableUnits <= 0)
      .map(v => ({
        product: product.name || product.id,
        variant: v.name || v.weight || v.id || 'Unnamed Variant',
        image: product.images?.main || product.images?.banner || null,
      }));
  });
  return { products: rows.map(row => row.product), outOfStockVariants };
}

function stripStockFieldsFromWrite(body) {
  if (!body || typeof body !== 'object') return body;
  const cleaned = { ...body };
  delete cleaned.stockStatus;
  delete cleaned.stock;
  delete cleaned.units_in_stock;
  delete cleaned.packagedStock;
  return cleaned;
}

module.exports = {
  LOW_STOCK_THRESHOLD,
  deriveStockStatusFromVariants,
  attachStockStatus,
  attachStockStatusToMany,
  catalogWithStockAlerts,
  stripStockFieldsFromWrite,
};
