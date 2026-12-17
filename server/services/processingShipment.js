const axios = require('axios');
const http = require('node:http');
const https = require('node:https');
const { serializeMilestones } = require('./orderMilestones');

const keepAliveHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 20 });
const keepAliveHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 20 });

// The storefront owns the courier credentials and commits the order status
// alongside its AWB. Never forward a Firebase token to a caller-specified host.
function storefrontOrigin() {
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

async function processOrder(req, res) {
  const origin = storefrontOrigin();
  const id = encodeURIComponent(req.params.orderId);
  try {
    const { data } = await axios.post(
      `${origin}/api/logistics/orders/${id}/process-shipment`,
      { deliveryCity: req.body.deliveryCity },
      {
        headers: { Authorization: req.headers.authorization },
        maxRedirects: 0,
        timeout: 40000,
        httpAgent: keepAliveHttpAgent,
        httpsAgent: keepAliveHttpsAgent,
      }
    );
    if (!data?.awb) throw new Error('Missing AWB');
    return res.json({ statusUpdated: 'processing', awb: data.awb, existing: data.existing });
  } catch (error) {
    const response = error.response;
    if ([400, 403, 404, 409, 422, 503].includes(response?.status) && response.data?.message) {
      return res.status(response.status).json({ message: response.data.message });
    }
    return res.status(503).json({
      message: 'Could not confirm shipment. Check the storefront service and Shadowfax 360 before retrying.',
    });
  }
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

module.exports = { processOrder, bookingPending, refreshTracking, generateShippingLabel };
