const CARRIER_MILESTONES = ['shippedDate', 'outForDeliveryDate', 'deliveredDate'];
const CARRIER_STAGES = ['shipped', 'out for delivery', 'delivered'];
const BOOKING_STATES = ['pending', 'review', 'rejected', 'booked'];
const SHADOWFAX_MANAGED_MESSAGE = 'Shipment statuses are managed automatically by Shadowfax.';

function isShadowfaxManaged(order = {}) {
  const logistics = order.logistics || {};
  if ([order.carrier, logistics.carrier].some(value => typeof value === 'string' && value.trim().toLowerCase() === 'shadowfax')) return true;
  if (BOOKING_STATES.includes(order.shipmentBooking?.state)) return true;
  if (CARRIER_MILESTONES.some(key => logistics.milestone_sources?.[key] === 'shadowfax')) return true;
  const awb = logistics.awb_number || order.tracking_number;
  if (!awb || !/^[A-Za-z0-9_-]+$/.test(awb)) return false;
  return [logistics.customer_track_url, order.customer_track_url].some(raw => {
    try {
      const url = new URL(raw);
      const route = url.hash.match(/^#\/track\/([A-Za-z0-9_-]+)(?:\/|$)/);
      return url.origin === 'https://tracker.shadowfax.in' && !url.username && !url.password &&
        (route?.[1] === awb || url.pathname.replace(/\/$/, '') === '/track/' + awb);
    } catch { return false; }
  });
}

function isCarrierStage(status) {
  return CARRIER_STAGES.includes(String(status).toLowerCase());
}

function requiresShadowfaxForwardUpdates(order = {}) {
  return isShadowfaxManaged(order) ||
    (![order.carrier, order.logistics?.carrier].some(value => typeof value === 'string' && value.trim()) &&
      !order.tracking_number && !order.logistics?.awb_number);
}

// Only carrier-confirmed terminal return scans establish physical return.
// A return request, lost parcel, or an in-transit return is not stock received.
function carrierReturnConfirmed(order) {
  return ['rto_d', 'rts_d', 'returned_to_client'].includes(String(order.logistics?.status || '').toLowerCase());
}

function carrierCancellationConfirmed(order) {
  const status = String(order.logistics?.status || '').toLowerCase();
  const prior = String(order.status || '').toLowerCase();
  return ['cancelled', 'cancelled_by_customer'].includes(status) &&
    !order.logistics?.picked_at && !order.shippedDate && !order.outForDeliveryDate && !order.deliveredDate &&
    ['placed', 'processing', 'cancelled'].includes(prior);
}

function hasActiveShipment(order) {
  const booking = order.shipmentBooking?.state;
  if (['pending', 'review', 'booked'].includes(booking)) return true;
  return isShadowfaxManaged(order) && (booking !== 'rejected' || Boolean(order.logistics?.awb_number || order.tracking_number));
}

// Normalize persisted dates without inventing a value from the current time,
// server receipt time, or another milestone. Preserve date-only values for
// non-carrier legacy records; the UI requires time precision for carrier proof.
function serializeDate(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  let date;
  try {
    if (value instanceof Date) date = value;
    else if (typeof value === 'number') date = new Date(value);
    else if (typeof value.toDate === 'function') date = value.toDate();
    else if (typeof (value.seconds ?? value._seconds) === 'number') {
      date = new Date((value.seconds ?? value._seconds) * 1000);
    }
  } catch { return null; }
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

// Used for Firestore snapshots AND the delegated tracking response. Only
// serialize fields actually present, so a legacy response cannot clear dates.
function serializeMilestones(record) {
  const result = {};
  for (const key of ['createdAt', 'created_at', 'processingDate', ...CARRIER_MILESTONES, 'picked_at']) {
    if (Object.hasOwn(record, key)) result[key] = serializeDate(record[key]);
  }
  if (record.logistics && typeof record.logistics === 'object') {
    result.logistics = { ...record.logistics };
    if (Object.hasOwn(record.logistics, 'picked_at')) {
      result.logistics.picked_at = serializeDate(record.logistics.picked_at);
    }
    if (Object.hasOwn(record.logistics, 'last_updated')) {
      result.logistics.last_updated = serializeDate(record.logistics.last_updated);
    }
  }
  return result;
}

module.exports = { isShadowfaxManaged, isCarrierStage, requiresShadowfaxForwardUpdates, carrierReturnConfirmed, carrierCancellationConfirmed, hasActiveShipment, SHADOWFAX_MANAGED_MESSAGE, serializeMilestones, serializeDate };
