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

function bookingPending(order) {
  return ['pending', 'review'].includes(order.shipmentBooking?.state);
}

module.exports = { processOrder, bookingPending, refreshTracking };
