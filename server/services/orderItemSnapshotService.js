const { db } = require('../firebase/firebase-config');

function getProductCategoryIds(productData) {
  if (!productData) return [];
  if (Array.isArray(productData.categoryIds) && productData.categoryIds.length > 0) {
    return productData.categoryIds;
  }
  if (productData.categoryId) {
    return [productData.categoryId];
  }
  return [];
}

function customAdminPrice(value) {
  const num = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(num) || num < 0 || num > 1e9) {
    return null;
  }
  return Math.round(num * 100) / 100;
}

async function enrichOrderLineItem(item, variantData, options = {}) {
  const productId = item.productId || item.product_id;
  const variantId = item.variantId || item.variant_id;
  const quantity = item.quantity;

  let productData = {};
  if (productId) {
    const productSnap = await db.collection('products').doc(productId).get();
    if (productSnap.exists) {
      productData = productSnap.data();
    }
  }

  const productName =
    productData.name || item.productName || item.name || '';
  const categoryIds = getProductCategoryIds(productData);
  const weight =
    variantData.weight ||
    variantData.name ||
    item.weight ||
    item.variant_name ||
    '';
  const catalogPrice = variantData.price ?? 0;
  const customPrice = options.allowCustomPrice
    ? customAdminPrice(item.unit_price ?? item.price)
    : null;
  if (options.allowCustomPrice && customPrice === null) {
    throw new Error('Offline order items must have a valid non-negative unit price.');
  }
  const unitPrice = customPrice !== null ? customPrice : (variantData.price ?? item.unit_price ?? item.price ?? 0);
  const originalPrice =
    (typeof variantData.originalPrice === 'number'
      ? variantData.originalPrice
      : variantData.price) ??
    item.original_price ??
    unitPrice;

  const productImage =
    item.image ||
    item.imageUrl ||
    variantData.image ||
    variantData.imageUrl ||
    productData.images?.main ||
    (Array.isArray(productData.images?.gallery) ? productData.images.gallery[0] : null) ||
    (Array.isArray(productData.images) ? productData.images[0] : null) ||
    productData.image ||
    '';
  const itemDiscount = options.allowCustomPrice
    ? (customAdminPrice(item.discount ?? 0) ?? 0)
    : (variantData.discount ?? item.discount ?? 0);
  return {
    ...item,
    image: productImage,
    productId,
    product_id: productId,
    variantId,
    variant_id: variantId,
    quantity,
    productName,
    name: productName,
    categoryIds,
    weight,
    variant_name: weight,
    price: unitPrice,
    unit_price: unitPrice,
    ...(customPrice !== null ? { effective_unit_price: customPrice, catalog_price: catalogPrice } : {}),
    original_price: originalPrice,
    gstPercentage: variantData.gstPercentage ?? item.gstPercentage ?? 0,
    cessRate: variantData.cessRate ?? item.cessRate ?? 0,
    discount: itemDiscount,
  };
}

module.exports = {
  getProductCategoryIds,
  enrichOrderLineItem,
};
