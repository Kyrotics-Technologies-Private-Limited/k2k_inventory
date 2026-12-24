const axios = require('axios');
const http = require('node:http');
const https = require('node:https');
const { serializeMilestones } = require('./orderMilestones');
const { StockError } = require('./warehouseStockService');

const keepAliveHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 20 });
const keepAliveHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 20 });

// The storefront owns the courier credentials and commits the order status
// alongside its AWB. Never forward a Firebase token to a caller-specified host.
function storefrontOrigin() {
  const configured = typeof process.env.STOREFRONT_API_URL === 'string' ? process.env.STOREFRONT_API_URL.trim() : '';
  if (configured) {
    const url = new URL(configured);
    if (process.env.APP_ENV === 'production' && url.protocol !== 'https:') {
      throw new StockError('Production STOREFRONT_API_URL must use HTTPS.', 503);
    }
    return url.origin;
  }
  return process.env.APP_ENV === 'production'
    ? 'https://univillage-backend-hdnhw5l6lq-uc.a.run.app'
    : process.env.K_SERVICE
      ? 'https://k2k-storefront-api-42827689186.us-central1.run.app'
      : 'http://127.0.0.1:5567';
}

async function refreshTracking(req, res) {
  const id = req.params.orderId;
  if (!id || id.includes('/') || id === '.' || id === '..') {
    return res.status(400).json({ message: 'Invalid order ID.' });
  }
  try {
    const { data } = await axios.get(
      `${storefrontOrigin()}/api/logistics/orders/${encodeURIComponent(id)}/track`,
      {
        headers: { Authorization: req.headers.authorization },
        maxRedirects: 0,
        timeout: 15000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    return res.json({ ...data, ...serializeMilestones(data) });
  } catch (error) {
    const status = error.response?.status;
    return res.status([400, 401, 403, 404, 429].includes(status) ? status : 503)
      .json({ message: 'Could not refresh shipment tracking.' });
  }
}

async function processOrder(req, res, { allowTestingFallback = false, onProcessed } = {}) {
  const origin = storefrontOrigin();
  const id = encodeURIComponent(req.params.orderId);
  let data;
  try {
    ({ data } = await axios.post(
      `${origin}/api/logistics/orders/${id}/process-shipment`,
      { deliveryCity: req.body.deliveryCity },
      {
        headers: { Authorization: req.headers.authorization },
        maxRedirects: 0,
        timeout: 40000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    ));
    if (!data?.awb) throw new Error('Missing AWB');
  } catch (error) {
    const response = error.response;
    const isUpstreamUnavailable = !response || [502, 503, 504].includes(response.status);
    if (allowTestingFallback && isUpstreamUnavailable) {
      return { handled: false };
    }
    if ([400, 403, 404, 409, 422, 503].includes(response?.status) && response.data?.message) {
      res.status(response.status).json({ message: response.data.message });
      return { handled: true };
    }
    res.status(503).json({
      message: 'Could not confirm shipment. Check the storefront service and Shadowfax 360 before retrying.',
    });
    return { handled: true };
  }
  // Booking has already committed. Run the optional Inventory-only step outside
  // the courier error path, so an invoice failure cannot trigger a rebooking.
  const invoice = onProcessed ? await onProcessed() : {};
  res.json({ statusUpdated: 'processing', awb: data.awb, existing: data.existing, ...invoice });
  return { handled: true };
}

const LABEL_ERRORS = {
  400: ['INVALID_ORDER', 'Invalid order ID or request parameters.'],
  401: ['AUTH_REQUIRED', 'Authentication required. Please sign in again.'],
  403: ['ADMIN_REQUIRED', 'Administrator access required.'],
  404: ['ORDER_NOT_FOUND', 'Order not found.'],
  409: ['NOT_ELIGIBLE', 'Shipment is not eligible for a shipping label. Verify booking, AWB and pickup status.'],
  502: ['CARRIER_FAILURE', 'Could not retrieve a verified shipping label from Shadowfax.'],
  503: ['LABEL_UNAVAILABLE', 'Shipping label temporarily unavailable.'],
  504: ['CARRIER_TIMEOUT', 'Shadowfax did not respond in time. Try again later.'],
};

function validLabelData(data, id) {
  if (data?.orderId !== id || data.fileType !== 'pdf' ||
      typeof data.awb !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/.test(data.awb) ||
      typeof data.labelUrl !== 'string' || !data.labelUrl.startsWith('https://') || data.labelUrl.length > 8192 || /[\s\x00-\x1f\x7f\\]/.test(data.labelUrl)) return null;
  try {
    const url = new URL(data.labelUrl);
    if (url.origin !== 'https://storage.googleapis.com' || url.username || url.password || url.hash ||
        url.pathname.split('/').filter(Boolean).length < 2) return null;
  } catch { return null; }
  // The Storefront API does not guarantee expiry metadata. Do not invent or
  // persist an expiry: always request a fresh label when the admin needs one.
  return { orderId: id, awb: data.awb, fileType: 'pdf', labelUrl: data.labelUrl };
}

// Storefront owns the order read, eligibility check and carrier credentials.
// Do not forward caller-provided AWBs, URLs or other payload fields.
async function generateShippingLabel(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const id = req.params.orderId;
  const fail = (status) => {
    const [code, message] = LABEL_ERRORS[status];
    return res.status(status).json({ success: false, code, message });
  };
  if (typeof id !== 'string' || !/^[^/\\\x00-\x1f\x7f]{1,256}$/.test(id) || id === '.' || id === '..' ||
      Object.keys(req.query || {}).length ||
      (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length))) {
    return fail(400);
  }
  try {
    const { data } = await axios.post(
      `${storefrontOrigin()}/api/orders/${encodeURIComponent(id)}/shipping-label`, {},
      { headers: { Authorization: req.headers.authorization, 'Content-Type': 'application/json' }, maxRedirects: 0, timeout: 35000,
        httpAgent: keepAliveHttpAgent, httpsAgent: keepAliveHttpsAgent, maxContentLength: 16384 }
    );
    const result = validLabelData(data, id);
    return result ? res.json(result) : fail(502);
  } catch (error) {
    // Never relay raw carrier responses, signed URLs or Axios error objects.
    if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') return fail(504);
    const status = error?.response?.status;
    // An HTML/string 404 usually means the Storefront route has not been deployed.
    if (status === 404 && (!error.response.data || typeof error.response.data !== 'object' || Array.isArray(error.response.data))) return fail(503);
    if (Number.isInteger(status) && Object.hasOwn(LABEL_ERRORS, status)) return fail(status);
    return fail(503);
  }
}

function bookingPending(order) {
  return ['pending', 'review'].includes(order.shipmentBooking?.state);
}

const TERMINAL_LINK_STATES = new Set(['cancelled', 'canceled', 'expired', 'closed']);

class StorefrontBridgeError extends StockError {
  constructor(message, status = 503, code = 'storefront_bridge_error', extras = {}) {
    super(message, status);
    this.code = code;
    Object.assign(this, extras);
  }
}

function relayStorefrontError(error, fallbackStatus, fallbackCode, fallbackMessage) {
  if (error instanceof StorefrontBridgeError) throw error;
  if (error instanceof StockError) {
    throw new StorefrontBridgeError(error.message, error.status, fallbackCode);
  }
  if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') {
    throw new StorefrontBridgeError(
      'Storefront payment service timed out. Check order status or retry safely.',
      504,
      'storefront_timeout',
      { recoverable: true }
    );
  }
  const status = error?.response?.status;
  const body = error?.response?.data && typeof error.response.data === 'object' ? error.response.data : {};
  const message = typeof body.message === 'string' && body.message ? body.message : fallbackMessage;
  const code = typeof body.code === 'string' && body.code ? body.code : fallbackCode;

  if (Number.isInteger(status) && status >= 400 && status <= 504) {
    throw new StorefrontBridgeError(message, status, code, {
      ...(body.orderId ? { orderId: body.orderId } : {}),
      ...(body.intentId ? { intentId: body.intentId } : {}),
      ...(body.providerLinkId ? { providerLinkId: body.providerLinkId } : {}),
      ...(body.recoverable !== undefined ? { recoverable: body.recoverable } : {}),
    });
  }

  throw new StorefrontBridgeError(fallbackMessage, fallbackStatus, fallbackCode);
}

/**
 * Call the Storefront backend to calculate authoritative commercial pricing,
 * verify customer identity/membership, validate delivery address ownership, and
 * verify Shadowfax pincode serviceability.
 */
async function requestAssistedOrderQuote(payload, authorization) {
  if (typeof authorization !== 'string' || !authorization.trim()) {
    throw new StorefrontBridgeError('Authorization is required.', 401, 'unauthorized');
  }
  try {
    const { data } = await axios.post(
      `${storefrontOrigin()}/api/payments/admin/assisted-quote`,
      payload,
      {
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        maxRedirects: 0,
        timeout: 15000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    return data;
  } catch (error) {
    relayStorefrontError(
      error,
      503,
      'assisted_quote_unavailable',
      'Unable to obtain authoritative order quote from the Storefront service.'
    );
  }
}

/**
 * Call the Storefront backend to create or safely recover a Razorpay Payment Link
 * for an already-persisted Admin-Assisted order.
 */
async function generateAssistedPaymentLinkOnStorefront(
  { orderId, expiresInSeconds, regenerateIfTerminal = false },
  authorization
) {
  if (typeof orderId !== 'string' || !orderId || orderId.includes('/') || orderId === '.' || orderId === '..') {
    throw new StorefrontBridgeError('Invalid order ID.', 400, 'invalid_order_id');
  }
  if (typeof authorization !== 'string' || !authorization.trim()) {
    throw new StorefrontBridgeError('Authorization is required to generate a payment link.', 401, 'unauthorized');
  }
  try {
    const { data } = await axios.post(
      `${storefrontOrigin()}/api/payments/admin/assisted-links`,
      { orderId, expiresInSeconds, regenerateIfTerminal },
      {
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        maxRedirects: 0,
        timeout: 25000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    return data;
  } catch (error) {
    relayStorefrontError(
      error,
      503,
      'payment_link_generation_failed',
      'Unable to generate or confirm Razorpay Payment Link via Storefront service.'
    );
  }
}

/**
 * Cancel an active Razorpay Payment Link through the Storefront backend before
 * marking an unpaid assisted order cancelled in Firestore, preventing
 * payment-after-cancellation conflicts.
 */
async function cancelAssistedPaymentLink(orderId, providerLinkId, authorization) {
  if (typeof orderId !== 'string' || !orderId || orderId.includes('/') || orderId === '.' || orderId === '..') {
    throw new StockError('Invalid order ID.', 400);
  }
  if (typeof providerLinkId !== 'string' || !/^plink_[A-Za-z0-9]+$/.test(providerLinkId)) {
    throw new StockError('Invalid Razorpay payment link ID.', 400);
  }
  if (typeof authorization !== 'string' || !authorization.trim()) {
    throw new StockError('Authorization is required to cancel an active payment link.', 401);
  }

  try {
    const { data } = await axios.post(
      `${storefrontOrigin()}/api/orders/${encodeURIComponent(orderId)}/cancel-payment-link`,
      { providerLinkId },
      {
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        maxRedirects: 0,
        timeout: 15000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    const state = String(data?.state || '').toLowerCase();
    if (data?.cancelled !== true || !TERMINAL_LINK_STATES.has(state)) {
      throw new StockError('Could not confirm payment-link cancellation. Order was not cancelled.', 503);
    }
    return { cancelled: true, state };
  } catch (error) {
    if (error instanceof StockError) throw error;
    const status = error?.response?.status;
    const message = error?.response?.data?.message;
    if (status === 409) {
      throw new StockError(
        message || 'Payment link has already been paid or cannot be cancelled. Refresh order status first.',
        409
      );
    }
    if ([400, 401, 403, 404].includes(status) && message) {
      throw new StockError(message, status);
    }
    throw new StockError(
      'Could not cancel the Razorpay payment link. Order remains active so payment cannot occur after cancellation.',
      503
    );
  }
}

async function checkPincodeServiceabilityOnStorefront(pincode) {
  const cleanPin = typeof pincode === 'string' || typeof pincode === 'number' ? String(pincode).trim() : '';
  if (!/^[1-9]\d{5}$/.test(cleanPin)) {
    throw new StorefrontBridgeError('Enter a valid 6-digit Indian pincode.', 400, 'invalid_pincode');
  }
  const isTesting = process.env.APP_ENV === 'testing';
  try {
    const { data } = await axios.get(
      `${storefrontOrigin()}/api/logistics/serviceability`,
      {
        params: { pincode: cleanPin, service: 'customer_delivery' },
        maxRedirects: 0,
        timeout: 15000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    const rows = Array.isArray(data?.results) ? data.results : [];
    const entry = rows.find((row) => String(row?.pincode) === cleanPin) || rows[0];
    if (isTesting && entry?.isServiceable !== true) {
      return {
        pincode: cleanPin,
        serviceable: true,
        services: ['standard'],
        estimatedDeliveryDays: '2-3 days',
        testingFallback: true,
      };
    }
    return {
      pincode: cleanPin,
      serviceable: entry?.isServiceable === true,
      services: Array.isArray(entry?.services) ? entry.services : [],
    };
  } catch (error) {
    const status = error?.response?.status;
    if (isTesting && (!error?.response || [500, 502, 503, 504].includes(status))) {
      return {
        pincode: cleanPin,
        serviceable: true,
        services: ['standard'],
        estimatedDeliveryDays: '2-3 days',
        testingFallback: true,
      };
    }
    relayStorefrontError(
      error,
      503,
      'serviceability_unavailable',
      'Unable to verify delivery pincode serviceability right now.'
    );
  }
}

async function sendAssistedPaymentLinkSmsOnStorefront(orderId, authorization) {
  if (typeof orderId !== 'string' || !orderId || orderId.includes('/') || orderId === '.' || orderId === '..') {
    throw new StorefrontBridgeError('Invalid order ID.', 400, 'invalid_order_id');
  }
  if (typeof authorization !== 'string' || !authorization.trim()) {
    throw new StorefrontBridgeError('Authorization is required.', 401, 'unauthorized');
  }
  try {
    const { data } = await axios.post(
      `${storefrontOrigin()}/api/payments/admin/assisted-links/${encodeURIComponent(orderId)}/notify-sms`,
      {},
      {
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        maxRedirects: 0,
        timeout: 15000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    return data;
  } catch (error) {
    relayStorefrontError(
      error,
      503,
      'sms_notification_failed',
      'Unable to trigger Razorpay payment link SMS notification.'
    );
  }
}

async function checkAssistedPaymentStatusOnStorefront(orderId, authorization) {
  if (typeof orderId !== 'string' || !orderId || orderId.includes('/') || orderId === '.' || orderId === '..') {
    throw new StorefrontBridgeError('Invalid order ID.', 400, 'invalid_order_id');
  }
  if (typeof authorization !== 'string' || !authorization.trim()) {
    throw new StorefrontBridgeError('Authorization is required.', 401, 'unauthorized');
  }
  try {
    const { data } = await axios.post(
      `${storefrontOrigin()}/api/payments/admin/assisted-links/${encodeURIComponent(orderId)}/check-status`,
      {},
      {
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        maxRedirects: 0,
        timeout: 25000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    return data;
  } catch (error) {
    relayStorefrontError(
      error,
      503,
      'payment_status_check_failed',
      'Unable to check Razorpay payment status right now.'
    );
  }
}

module.exports = {
  processOrder,
  bookingPending,
  refreshTracking,
  generateShippingLabel,
  cancelAssistedPaymentLink,
  StorefrontBridgeError,
  requestAssistedOrderQuote,
  generateAssistedPaymentLinkOnStorefront,
  checkPincodeServiceabilityOnStorefront,
  sendAssistedPaymentLinkSmsOnStorefront,
  checkAssistedPaymentStatusOnStorefront,
};
