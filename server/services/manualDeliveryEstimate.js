const { isShadowfaxManaged } = require('./orderMilestones');

const MANUAL_SOURCE = 'admin_manual';
const CARRIER_SOURCES = new Set(['shadowfax_booking', 'shadowfax_tracking', 'shadowfax_webhook', 'shadowfax']);
const ACTIVE_STAGES = new Set(['processing', 'shipped', 'out for delivery']);
const CLOSED_CODES = new Set(['delivered', 'lost', 'cancelled', 'cancelled_by_customer', 'rto', 'rts', 'in_transit_return', 'rts_in_process', 'rto_nd', 'rts_nd', 'rto_d', 'rts_d', 'returned_to_client']);

class EstimateError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function hasCarrierEstimate(order) {
  const source = order.estimated_delivery_source;
  const date = order.estimated_delivery_date || order.logistics?.estimated_delivery_date;
  // Protect existing carrier promises, including legacy nested dates.
  return Boolean((CARRIER_SOURCES.has(source) && date) || (!source && order.logistics?.estimated_delivery_date));
}

function buildManualEstimate(order, date, expectedAwb, timestamp) {
  if (!validDay(date)) throw new EstimateError('Select a valid delivery date.');
  const awb = order.logistics?.awb_number || order.tracking_number;
  const state = order.shipmentBooking?.state;
  const carriers = [order.carrier, order.logistics?.carrier].filter(Boolean);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/.test(awb || '') || awb !== expectedAwb ||
      (order.tracking_number && order.tracking_number !== awb) || !isShadowfaxManaged(order) ||
      !carriers.length || carriers.some(value => String(value).trim().toLowerCase() !== 'shadowfax') ||
      (state && state !== 'booked') || order.orderChannel === 'offline' || order.distributorId ||
      !ACTIVE_STAGES.has(String(order.status).toLowerCase()) ||
      CLOSED_CODES.has(String(order.logistics?.status || '').toLowerCase())) {
    throw new EstimateError('Delivery date can only be set for the current active booked Shadowfax shipment.', 409);
  }
  if (hasCarrierEstimate(order)) throw new EstimateError('A Shadowfax API delivery date is already available. Refresh this order.', 409);
  return {
    estimated_delivery_date: date,
    estimated_delivery_source: MANUAL_SOURCE,
    estimated_delivery_updated_at: timestamp(),
  };
}

function createManualEstimateHandler(db, timestamp) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const id = req.params.orderId;
    const { date, awb } = req.body || {};
    if (!id || id.includes('/') || id === '.' || id === '..' || !validDay(date) ||
        typeof awb !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(awb)) {
      return res.status(400).json({ message: 'A valid order, AWB and delivery date are required.' });
    }
    try {
      const ref = db.collection('orders').doc(id);
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new EstimateError('Order not found.', 404);
        tx.update(ref, buildManualEstimate(snap.data(), date, awb, timestamp));
      });
      return res.json({ estimated_delivery_date: date, estimated_delivery_source: MANUAL_SOURCE });
    } catch (error) {
      if (error instanceof EstimateError) return res.status(error.status).json({ message: error.message });
      console.error('Manual delivery estimate save failed', { code: error.code });
      return res.status(500).json({ message: 'Could not save delivery date.' });
    }
  };
}

module.exports = { buildManualEstimate, createManualEstimateHandler, validDay };
