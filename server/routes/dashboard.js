const express = require("express");
const router = express.Router();
const admin = require("firebase-admin");
const firebaseAuth = require("../middleware/firebaseAuth");
const requireAdmin = require("../middleware/requireAdmin");
const { physicalVariantUnits } = require("../services/warehouseVariantMapping");
const { recordedRevenueLines } = require('../services/invoicePdf');

const db = admin.firestore();

/**
 * Dashboard API - Revenue Calculation Fix
 * 
 * CHANGED: Revenue calculation method from using order.total_amount to 
 * calculating from line items × variant prices (same as Finance Analysis)
 * 
 * This ensures consistency between Admin Dashboard and Finance Analysis pages.
 * 
 * Previous method: totalRevenue += data.total_amount
 * New method: Calculate revenue from each order item using current variant prices
 */

// Helper to check if a timestamp is from this month
function isThisMonth(timestamp) {
  const date = timestamp.toDate();
  const now = new Date();
  return (
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear()
  );
}

// Helper to format date as YYYY-MM-DD
function formatDate(date) {
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type).value).join('-');
}

const inFlightStats = new Map();

function buildDashboardPayload({ startDate, endDate }) {
  const key = `${startDate || ''}::${endDate || ''}`;
  if (inFlightStats.has(key)) return inFlightStats.get(key);
  const task = computeDashboardStats({ startDate, endDate }).finally(() => {
    inFlightStats.delete(key);
  });
  inFlightStats.set(key, task);
  return task;
}

async function computeDashboardStats({ startDate, endDate }) {
    // Set default to last one month if no dates provided
    const currentDate = new Date();
    const defaultStartDate = new Date(currentDate);
    defaultStartDate.setMonth(currentDate.getMonth() - 1);

    // Parse dates consistently - treat as local dates, not UTC
    const startDateFilter = startDate ? new Date(startDate + 'T00:00:00+05:30') : defaultStartDate;
    const endDateFilter = endDate ? new Date(endDate + 'T23:59:59.999+05:30') : currentDate;
    const startTime = startDateFilter.getTime();
    const endTime = endDateFilter.getTime();

    // Independent reads run concurrently. Only the fields used by these metrics
    // are transferred; counting customers does not download user documents.
    const [ordersSnapshot, usersCount, productsSnapshot] = await Promise.all([
      db.collection("orders").select('_devSeed', 'createdAt', 'created_at', 'timestamp', 'status', 'items', 'userId', 'user_id', 'distributorId', 'orderChannel', 'total_amount', 'shipping_amount', 'shipping_fee', 'kp_discount_percentage').get(),
      db.collection("users").count().get(),
      db.collection("products").select('name', 'status', 'category', 'images').get(),
    ]);
    const totalCustomers = usersCount.data().count;

    let totalRevenue = 0;
    let monthlyRevenue = 0;
    let monthlyOrders = 0;
    let revenueCustomers = new Set(); // Track unique customers who placed revenue-generating orders
    let revenueByCategory = {}; // Track revenue by category
    let salesByCategory = {}; // Track units sold by category

    const orderStatusCounts = {
      placed: 0,
      processing: 0,
      shipped: 0,
      'out for delivery': 0,
      delivered: 0,
      cancelled: 0,
      returned: 0,
      returning: 0,
      'return requested': 0,
      lost: 0,
    };

    const chartData = {}; // e.g., { "2025-07-01": 1000 }

    // Sales aggregation windows
    const now = new Date();
    const threeMonthsAgo = new Date(now);
    threeMonthsAgo.setMonth(now.getMonth() - 3);
    const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const productSalesLast3Months = {}; // { [productId]: totalSold }
    const productSalesLastWeek = {}; // { [productId]: totalSold }

    // First, fetch all variants to calculate revenue accurately
    const allVariants = new Map(); // variantId -> variant data

    // Map genuine active catalog products (excluding disabled/draft)
    const activeProductDocMap = new Map();
    productsSnapshot.docs.forEach((doc) => {
      const pData = doc.data();
      const status = (pData.status || 'active').toLowerCase();
      if (status !== 'disabled' && status !== 'draft') {
        activeProductDocMap.set(doc.id, { id: doc.id, ...pData });
      }
    });

    const productSalesInPeriod = {}; // { [productId]: totalSold }
    const productRevenueInPeriod = {}; // { [productId]: totalRevenue }

    const variantsByProduct = new Map();
    const productDocs = productsSnapshot.docs;
    for (let offset = 0; offset < productDocs.length; offset += 10) {
      const batch = productDocs.slice(offset, offset + 10);
      await Promise.all(batch.map(async (productDoc) => {
        const col = db.collection("products").doc(productDoc.id).collection("variants");
        const variantsSnapshot = await (typeof col.select === 'function'
          ? col.select('name', 'weight', 'price', 'units_in_stock', 'warehouseStock')
          : col).get();
        variantsSnapshot.forEach((variantDoc) => {
          const variant = variantDoc.data();
          const entry = { ...variant, productId: productDoc.id };
          allVariants.set(variantDoc.id, entry);
          if (!variantsByProduct.has(productDoc.id)) variantsByProduct.set(productDoc.id, new Map());
          variantsByProduct.get(productDoc.id).set(variantDoc.id, entry);
        });
      }));
    }

    // Now calculate revenue using real customer orders (ignore dev seed orders)
    ordersSnapshot.forEach((doc) => {
      const data = doc.data();
      if (data._devSeed === true) return; // Skip simulated dev seeds (e.g. prod_ghee test order)

      const orderDate = data.createdAt || data.created_at || data.timestamp || null;
      let orderJSDate = null;
      if (orderDate && typeof orderDate.toDate === "function") {
        orderJSDate = orderDate.toDate();
      } else if (orderDate && typeof orderDate === "string") {
        const parsed = new Date(orderDate);
        if (!isNaN(parsed.getTime())) orderJSDate = parsed;
      }
      const orderTsMs = orderJSDate ? orderJSDate.getTime() : NaN;
      const inSelectedRange = Number.isFinite(orderTsMs) && orderTsMs >= startTime && orderTsMs <= endTime;
      const status = (data.status || "placed").toLowerCase();
      const isRevenueStatus = !['cancelled', 'returned', 'lost', 'returning', 'return requested'].includes(status);
      const items = Array.isArray(data.items) ? data.items : [];

      // Calculate revenue from line items
      let orderRevenue = 0;
      const recorded = recordedRevenueLines(data);
      items.forEach((item, index) => {
        const variantId = item.variantId || item.variant_id;
        const variant = allVariants.get(variantId);
        const productId = item.productId || item.product_id || variant?.productId || item.comboId || item.combo_id;

        const quantity =
          typeof item.quantity === 'number'
            ? item.quantity
            : typeof item.qty === 'number'
              ? item.qty
              : 1;

        const itemRevenue = recorded[index] ?? 0;
        orderRevenue += itemRevenue;

        // Track revenue and units sold by category & product for revenue-generating orders
        if (inSelectedRange && isRevenueStatus) {
          const product = activeProductDocMap.get(productId);
          const category = item.category || product?.category || (item.comboId || item.combo_id ? 'Combo Packs' : 'Archived / Inactive');
          revenueByCategory[category] = (revenueByCategory[category] || 0) + itemRevenue;
          salesByCategory[category] = (salesByCategory[category] || 0) + quantity;

          if (productId && activeProductDocMap.has(productId)) {
            productSalesInPeriod[productId] = (productSalesInPeriod[productId] || 0) + quantity;
            productRevenueInPeriod[productId] = (productRevenueInPeriod[productId] || 0) + itemRevenue;
          }
        }

        // Bestseller windows (excluding cancelled/returned)
        if (orderJSDate && isRevenueStatus && productId && activeProductDocMap.has(productId)) {
          if (orderJSDate >= threeMonthsAgo) {
            productSalesLast3Months[productId] = (productSalesLast3Months[productId] || 0) + quantity;
          }
          if (orderJSDate >= oneWeekAgo) {
            productSalesLastWeek[productId] = (productSalesLastWeek[productId] || 0) + quantity;
          }
        }
      });

      // For incomplete legacy line snapshots use the saved payable amount less
      // recorded shipping. Do not invent a category allocation or catalog price.
      if (recorded.some(value => value === null) || !items.length) {
        const total = data.total_amount;
        const shipping = Number(data.shipping_amount ?? data.shipping_fee ?? 0);
        if (typeof total === 'number' && Number.isFinite(total) && total >= 0 && Number.isFinite(shipping)) {
          const remainder = Math.max(0, total - shipping - orderRevenue);
          orderRevenue += remainder;
          if (inSelectedRange && isRevenueStatus && remainder) revenueByCategory['Unallocated legacy sales'] = (revenueByCategory['Unallocated legacy sales'] || 0) + remainder;
        }
      }

      // Only count revenue for orders within the selected date range
      // Exclude cancelled and returned orders from revenue calculation
      if (inSelectedRange && isRevenueStatus) {
        totalRevenue += orderRevenue;
        monthlyRevenue += orderRevenue;
        monthlyOrders += 1;

        // Track unique customers/distributors who placed revenue-generating orders
        if (data.userId) {
          revenueCustomers.add(data.userId);
        } else if (data.distributorId) {
          revenueCustomers.add(`dist:${data.distributorId}`);
        }

        // Revenue by day (only for the selected date range)
        if (orderJSDate) {
          const day = formatDate(orderJSDate);
          chartData[day] = (chartData[day] || 0) + orderRevenue;
        }
      }

      // Order status counts
      if (Object.hasOwn(orderStatusCounts, status)) {
        orderStatusCounts[status] += 1;
      }
    });

    // Now process the variants for stock analysis (using the already fetched variants)
    let outOfStockVariants = [];
    let lowStockVariants = [];
    let overstockVariants = [];
    const productIdToName = {};
    const productIdToMainImage = {};
    const productTotalStock = {};
    const LOW_STOCK_THRESHOLD = 5;
    const OVERSTOCK_THRESHOLD = 100;

    // Process the already fetched variants for stock analysis
    productsSnapshot.docs.forEach((productDoc) => {
      const productData = productDoc.data();
      const productName = productData.name || productDoc.id;
      productIdToName[productDoc.id] = productName;
      try {
        productIdToMainImage[productDoc.id] =
          (productData.images && (productData.images.main || productData.images.banner)) || null;
      } catch (e) {
        productIdToMainImage[productDoc.id] = null;
      }

      // Skip disabled or draft products from active inventory alerts (out of stock, low stock, overstock)
      const productStatus = (productData.status || 'active').toLowerCase();
      if (productStatus === 'disabled' || productStatus === 'draft') {
        return;
      }

      // Get variants for this product from our allVariants map
      (variantsByProduct.get(productDoc.id) || new Map()).forEach((variant, variantId) => {
        if (variant.productId === productDoc.id) {
          // accumulate total stock per product
          if (typeof variant.units_in_stock === 'number') {
            productTotalStock[productDoc.id] = (productTotalStock[productDoc.id] || 0) + physicalVariantUnits(variant);
          }
          // Consider out of stock if units_in_stock is 0 or falsy
          if (variant.units_in_stock === 0 || variant.units_in_stock === undefined || variant.units_in_stock === null) {
            outOfStockVariants.push({
              product: productName,
              variant: variant.name || variant.weight || variantId || "Unnamed Variant",
              image: productIdToMainImage[productDoc.id] || null,
            });
          }

          const units = typeof variant.units_in_stock === 'number' ? variant.units_in_stock : null;
          if (units !== null && units > 0 && units <= LOW_STOCK_THRESHOLD) {
            lowStockVariants.push({
              product: productName,
              variant: variant.name || variant.weight || variantId || "Unnamed Variant",
              unitsInStock: units,
              image: productIdToMainImage[productDoc.id] || null,
            });
          }

          if (units !== null && units >= OVERSTOCK_THRESHOLD) {
            overstockVariants.push({
              product: productName,
              variant: variant.name || variant.weight || variantId || "Unnamed Variant",
              unitsInStock: units,
              image: productIdToMainImage[productDoc.id] || null,
              category: productData.category || 'Unknown',
            });
          }
        }
      });
    });


    // Orders were already filtered using their actual IST date boundaries.
    const chartArray = Object.entries(chartData)
      .map(([date, revenue]) => ({ date, revenue }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Build bestseller/quick seller arrays
    const toEntries = (salesMap) =>
      Object.entries(salesMap).map(([productId, totalSold]) => ({
        productId,
        productName: productIdToName[productId] || productId,
        image: productIdToMainImage[productId] || null,
        totalSold,
      }));

    // Bestsellers: keep ONLY the most sold products (include ties), not top 5
    const best3MEntries = toEntries(productSalesLast3Months);
    const maxBest3M = best3MEntries.length
      ? Math.max(...best3MEntries.map((e) => e.totalSold))
      : 0;
    const bestsellersLast3Months = best3MEntries
      .filter((e) => e.totalSold === maxBest3M)
      .sort((a, b) => b.totalSold - a.totalSold);

    // Also provide top 5 bestsellers (independent of ties) for analysis views
    const top5BestsellersLast3Months = best3MEntries
      .slice()
      .sort((a, b) => b.totalSold - a.totalSold)
      .slice(0, 5);

    // Quick sellers: keep top 5 by last week
    const quickSellersLastWeek = toEntries(productSalesLastWeek)
      .sort((a, b) => b.totalSold - a.totalSold)
      .slice(0, 5);

    // Least sellers: keep ONLY the least sold products (include ties), ignoring zeros if any
    const least3MEntries = best3MEntries.filter((e) => e.totalSold > 0);
    const minLeast3M = least3MEntries.length
      ? Math.min(...least3MEntries.map((e) => e.totalSold))
      : 0;
    const leastSellersLast3Months = (minLeast3M > 0
      ? least3MEntries.filter((e) => e.totalSold === minLeast3M)
      : [])
      .sort((a, b) => a.totalSold - b.totalSold);

    const slowWeekEntries = toEntries(productSalesLastWeek).filter((e) => e.totalSold > 0);
    const minSlowWeek = slowWeekEntries.length
      ? Math.min(...slowWeekEntries.map((e) => e.totalSold))
      : 0;
    const slowMoversLastWeek = (minSlowWeek > 0
      ? slowWeekEntries.filter((e) => e.totalSold === minSlowWeek)
      : [])
      .sort((a, b) => a.totalSold - b.totalSold);

    // Demanding products: percentile-based using last week's sales across ALL products
    const allProductIds = Object.keys(productIdToName);
    const salesVector = allProductIds.map((pid) => productSalesLastWeek[pid] || 0);
    const sortedSales = salesVector.slice().sort((a, b) => a - b);
    const percentileOf = (value) => {
      const countLE = sortedSales.filter((v) => v <= value).length;
      return Math.round((countLE / (sortedSales.length || 1)) * 100);
    };
    const demandingPool = allProductIds.map((productId) => {
      const sales = productSalesLastWeek[productId] || 0;
      return {
        productId,
        productName: productIdToName[productId] || productId,
        image: productIdToMainImage[productId] || null,
        lastWeekSales: sales,
        percentile: percentileOf(sales),
      };
    });
    demandingPool.sort((a, b) => b.percentile - a.percentile || b.lastWeekSales - a.lastWeekSales);
    const demandingTopK = Math.max(5, Math.ceil(demandingPool.length * 0.1));
    const demandingProducts = demandingPool.slice(0, demandingTopK);

    // Build activeProducts summary for the 2-product catalog overview
    const activeProducts = [];
    activeProductDocMap.forEach((product, productId) => {
      const variants = [];
      let totalStock = 0;
      (variantsByProduct.get(productId) || new Map()).forEach((variant, vId) => {
        if (variant.productId === productId) {
          const stock = typeof variant.units_in_stock === 'number' ? physicalVariantUnits(variant) : 0;
          totalStock += stock;
          variants.push({
            id: vId,
            name: variant.name || variant.weight || "Standard",
            weight: variant.weight || "",
            price: variant.price || 0,
            unitsInStock: stock,
          });
        }
      });

      activeProducts.push({
        id: productId,
        name: product.name,
        category: product.category || 'General',
        image: productIdToMainImage[productId] || null,
        totalStock,
        variants,
        unitsSoldPeriod: productSalesInPeriod[productId] || 0,
        unitsSold3M: productSalesLast3Months[productId] || 0,
        revenuePeriod: productRevenueInPeriod[productId] || 0,
      });
    });

    return {
      totalRevenue,
      monthlyRevenue,
      monthlyOrders,
      totalOrders: ordersSnapshot.size,
      totalCustomers,
      revenueCustomers: revenueCustomers.size, // Count of unique customers who placed revenue-generating orders
      orderStatusCounts,
      revenueByCategory, // Revenue breakdown by category
      salesByCategory, // Units sold breakdown by category
      activeProducts, // Structured active products overview
      revenueChart: chartArray, // for charts
      outOfStockVariants, // new field for dashboard warning
      bestsellersLast3Months,
      top5BestsellersLast3Months,
      quickSellersLastWeek,
      leastSellersLast3Months,
      slowMoversLastWeek,
      lowStockVariants,
      overstockVariants,
      demandingProducts,
    };
}

router.get("/stats", [firebaseAuth, requireAdmin], async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const response = await buildDashboardPayload({ startDate, endDate });
    return res.status(200).json(response);
  } catch (error) {
    console.error("Dashboard stats error:", error);
    res.status(500).json({ message: "Error fetching dashboard stats" });
  }
});

module.exports = router
