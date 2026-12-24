const express = require('express');
const router = express.Router();
const {
  getAllOrders,
  getOrderById,
  cancelOrder,
  updateOrder,
  trackOrder,
  getAllOrdersForAdmin,
  adminCreateOfflineOrder,
  adminRecordOfflineOrderPayment,
  adminUpdateOrderStatus,
  adminGetOrderById,
  getOrGenerateInvoice,
  adminCreateAssistedOrder,
  adminRetryAssistedPaymentLink,
  adminGetAssistedOrderById,
  adminGetAssistedCatalog,
  adminCheckAssistedServiceability,
  adminQuoteAssistedOrder,
  adminNotifyAssistedPaymentLinkSms,
  adminCheckAssistedPaymentStatus,
  internalDeductAssistedPayment,
  internalReleaseAssistedReservation,
} = require('../controllers/orderController');

const firebaseAuth = require('../middleware/firebaseAuth');
const requireAdmin = require('../middleware/requireAdmin');
const { requireAssistedServiceAuth } = require('../services/assistedInternalAuth');
const { refreshTracking, generateShippingLabel } = require('../services/processingShipment');
const { createManualEstimateHandler } = require('../services/manualDeliveryEstimate');
const { db, FieldValue } = require('../firebase/firebase-config');

// Storefront -> Inventory internal backend integration (HMAC-SHA256 service auth, no Firebase user token).
router.post('/internal/assisted/:orderId/deduct-payment', requireAssistedServiceAuth, internalDeductAssistedPayment);
router.post('/internal/assisted/:orderId/release-reservation', requireAssistedServiceAuth, internalReleaseAssistedReservation);

// Temporary label links are private, including error responses.
router.post('/:orderId/shipping-label', (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
}, firebaseAuth, requireAdmin, generateShippingLabel);

// All order routes require authentication
router.use(firebaseAuth);

// Admin routes - strictly restricted to administrators
router.get('/', requireAdmin, getAllOrdersForAdmin);
router.post('/admin/offline', requireAdmin, adminCreateOfflineOrder);
router.post('/admin/offline/:orderId/payments', requireAdmin, adminRecordOfflineOrderPayment);
router.get('/admin/assisted/catalog', requireAdmin, adminGetAssistedCatalog);
router.get('/admin/assisted/serviceability', requireAdmin, adminCheckAssistedServiceability);
router.post('/admin/assisted/quote', requireAdmin, adminQuoteAssistedOrder);
router.post('/admin/assisted', requireAdmin, adminCreateAssistedOrder);
router.get('/admin/assisted/:orderId', requireAdmin, adminGetAssistedOrderById);
router.post('/admin/assisted/:orderId/payment-link', requireAdmin, adminRetryAssistedPaymentLink);
router.post('/admin/assisted/:orderId/notify-sms', requireAdmin, adminNotifyAssistedPaymentLinkSms);
router.post('/admin/assisted/:orderId/check-payment', requireAdmin, adminCheckAssistedPaymentStatus);
// Register the specific customer route before the parameterized admin route.
router.get('/my-orders', getAllOrders);
router.get('/:orderId/invoice', requireAdmin, getOrGenerateInvoice);
router.get('/:orderId', requireAdmin, adminGetOrderById);
router.patch('/:orderId/status', requireAdmin, adminUpdateOrderStatus);
router.patch('/:orderId/delivery-estimate', requireAdmin, createManualEstimateHandler(db, () => FieldValue.serverTimestamp()));
router.post('/:orderId/track/refresh', requireAdmin, refreshTracking);

// User routes - authenticated customer operations
// Checkout and payment authority belong to the Storefront. Retire the legacy
// customer write route rather than allowing caller-supplied payment totals.
router.post('/create', (_req, res) => res.status(410).json({ message: 'Place orders through the UniVillage Storefront.' }));
router.put('/:orderId/cancel', cancelOrder);
router.put('/:orderId', updateOrder);
router.get('/:orderId/track', trackOrder);

module.exports = router;
