const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildManualEstimate, createManualEstimateHandler, validDay } = require('../services/manualDeliveryEstimate');

const booked = { status: 'Shipped', carrier: 'Shadowfax', tracking_number: 'SF123', shipmentBooking: { state: 'booked' }, logistics: { status: 'picked' } };
const stamp = () => 'server-timestamp';
const date = '2026-12-28';

test('manual estimate writes only EDD fields, retaining explicit provenance', () => {
  assert.deepEqual(buildManualEstimate(booked, date, 'SF123', stamp), { estimated_delivery_date: date, estimated_delivery_source: 'admin_manual', estimated_delivery_updated_at: 'server-timestamp' });
  assert.equal(buildManualEstimate({ ...booked, estimated_delivery_source: 'admin_manual', estimated_delivery_date: '2026-12-27' }, date, 'SF123', stamp).estimated_delivery_date, date);
});
test('reject invalid calendar dates', () => {
  for (const value of [null, '', '2026-02-30', '2026-12-28T10:00:00Z', '28/12/2026']) assert.equal(validDay(value), false);
  assert.equal(validDay('2028-02-29'), true);
});
test('reject unbooked, offline, returning, terminal, mismatched AWB and carrier EDD', () => {
  for (const order of [
    { ...booked, tracking_number: null }, { ...booked, status: 'Delivered' }, { ...booked, orderChannel: 'offline' },
    { ...booked, logistics: { status: 'rto' } }, { ...booked, shipmentBooking: { state: 'review' } },
    { ...booked, tracking_number: 'different' }, { ...booked, carrier: 'Other' },
    { ...booked, carrier: null }, { ...booked, logistics: { carrier: 'Other' } },
    { ...booked, logistics: { awb_number: 'SF567', carrier: 'Shadowfax' } },
    { ...booked, estimated_delivery_source: 'shadowfax_tracking', estimated_delivery_date: date },
    { ...booked, logistics: { estimated_delivery_date: date } },
  ]) assert.throws(() => buildManualEstimate(order, date, 'SF123', stamp), { status: 409 });
});
test('handler reads and writes transactionally and refuses a carrier date already saved', async () => {
  let current = booked;
  const updates = [];
  const db = { collection: () => ({ doc: () => 'ref' }), runTransaction: async fn => fn({ get: async () => ({ exists: true, data: () => current }), update: (_ref, patch) => updates.push(patch) }) };
  const handler = createManualEstimateHandler(db, stamp);
  const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  const req = { params: { orderId: 'order' }, body: { date, awb: 'SF123' } };
  await handler(req, res);
  assert.equal(res.code, 200);
  assert.equal(updates.length, 1);
  current = { ...booked, estimated_delivery_source: 'shadowfax_webhook', estimated_delivery_date: date };
  await handler(req, res);
  assert.equal(res.code, 409);
  assert.equal(updates.length, 1);
});
